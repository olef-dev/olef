# Triage and agent debugging

[← README](../README.md)

## When something goes wrong

Three verbs, in the order you'll usually reach for them:

```bash
olef why                       # verdict + evidence + next steps, in one read
olef log --last 5m --level e   # structured, app-scoped logcat behind it
olef collect                   # full offline bundle to hand off
```

**`why`** fuses the last crash/ANR (with stack frames mapped into your source
tree), recent error logs, the current screen, and network failures (when the
`net` proxy is up) into a single `verdict` — `app_crashed`,
`app_not_responding`, `tls_rejected`, `backend_errors`, `app_not_foreground`,
`log_errors_only`, or `no_obvious_cause` — with `evidence` and `hints`. It is
non-mutating: it reads the server only if that server is already reachable and
does not install/start it, create an adb forward, or change device state to get
a screen. Without a reachable server it marks screen evidence unavailable and
continues with adb/host evidence.

**`log`** is logcat shaped for an agent: scoped to the configured app by default
(`--all` for everything), windowed (`--last 60s`), filtered (`--level e`,
`--grep`, `--tag`), deduplicated (repeats collapse with a count), and with
crash/ANR blocks lifted out as parsed `{"type":"crash",…}` events — one JSON
object per line, then an action summary.

**`collect`** is the "I give up, here's everything" bundle: `doctor` output,
device info, logcat + crash buffer, screenshot, screen dump, and app state, all
in one directory. It degrades gracefully — the host-side diagnostics are
captured even if no already-established on-device server session is reachable,
without installing, starting, repairing, or forwarding one. `collect` is
passive with respect to device lifecycle: the selected device/AVD must already
be online, and it never starts an AVD, server, or adb forward. With global
`--redact` (or `redaction.enabled` in config), every JSON/text artifact is
filtered and the manifest records privacy status per file. Screenshot pixels
are never silently treated as safe: they remain marked potentially sensitive;
add `--redact-screenshots` to explicitly black out accessibility bounds
matching the active policy.

## Record a live Android mission

`olef review record --live` instruments the modified Kotlin functions in
two debug APKs. Your existing Bash test drives each build on the same running
emulator. The app supplies the arguments, branches and return values.
There is no capture harness to write. For a complete example, see
Field Lab in `samples/reviews/README.md`.

**Use trusted revisions and a trusted test on a disposable emulator.** Gradle,
the wrapper and the test run with your host permissions. The mission can change
device state and contact services. Use a test account and local endpoints.
Reviews include source, inputs, local values and possibly thread names and
stack locations. Treat the output as private. Recording refuses redaction mode.

Use a Unix host with Bash, Git, tar, JDK 21, the Android SDK configured through
`ANDROID_HOME`, and `adb` on PATH. Prepare the Gradle distribution and dependencies
in advance. Olef passes `--offline` to Gradle. Start a clean emulator, select its
serial and make sure the target application ID is absent. Connect Olef first
if the mission uses the Olef server.

```bash
olef -d emulator-5554 connect
olef -d emulator-5554 review record 'main..feature' \
  --repo /path/to/repo --android-project android \
  --live --threads --app org.example.myapp \
  --test /path/to/mission/test.sh --out-dir /tmp/mission-review
```

Omit `--android-project` when the Gradle project is at the repository root.
Add `--dry-run` to list changed functions and helper paths before executing
anything. Use `--file` or `--function` to narrow the diff, `--include` to pin
a helper, or `--no-auto-include` to limit stepping. Cross-file stepping is
enabled by default for live capture. Repeat `--gradle-property NAME=VALUE`
to configure both builds. Keep secrets out of command arguments.

Olef extracts each committed Gradle project to its own temporary directory,
weaves probes after `:app:compileDebugKotlin`, then builds one debug APK.
It verifies the application ID and the instrumented roots. For each side
it installs the APK, runs the same script in the script's directory with
`ANDROID_SERIAL` and `OLEF_DEVICE` set, stops the app, reads a bounded trace
through `run-as` and uninstalls the test APK. Your checkout stays untouched.
The script must exit successfully. Use `set -euo pipefail` and assert the
intended outcome. Olef checks the script hash and compares reported Olef
command names, step labels and success flags. Those checks cannot guarantee
identical server responses, timing or random inputs.

### Reading the recording

- `execution.json` lists the APK and mission digests, revisions, instrumented
  methods, reported steps, observed hits, matched visits and review paths.
  A zero-hit or unpaired function gets no walkthrough. If no calls match,
  recording fails with the coverage report. Try a mission that reaches the UI
  containing the change.
- Each matched function gets `recording.json`, `review.obr.json` and a standalone
  `walkthrough.html`. Multiple functions get separate subdirectories. Select
  a **visit** to examine the same serialized arguments on each side. Repeated
  argument snapshots pair in start order. No unobserved values are selectable.
- **Android execution** places calls on their executing Java threads. Select a
  blue bar to switch visits, drag a slider to step through a call, or use
  **Step into**, **Step over** and **Step out**. Each process has a separate
  clock in elapsed microseconds from probe initialization. Instrumentation
  affects timing, so durations are unsuitable for benchmarking.
- `--threads` additionally polls stacks roughly every 100 ms for up to two
  minutes after the first instrumented root begins. Amber dots show the
  first frame under the application ID package per sampled thread. They can include unrelated
  work. A gap leaves activity unknown. A sample cannot establish a wait, a
  dispatch relationship or a coroutine's identity.
- The optional OBRF extension `https://olef.dev/obrf/android/1` keeps execution
  metadata under `execution` and thread, arguments, caller frames and timestamps
  under `cases[caseId][side]`. Each `eventUs` array has one entry per observed
  event including the return, skipping alignment gaps. Core readers can ignore it.

### Current limits

The first version targets a single app process, a Gradle `:app` debug variant
and non-overloaded top-level Kotlin functions present under the same name
in a modified file in both revisions (`app/src/main` or `app/src/debug`).
It relies on Kotlin file facades, debug lines and local variable tables.
It does not trace arbitrary class methods, generated Compose entry points,
inlined bodies or coroutine resumptions. It records source line transitions
and available locals. An exception escaping a traced frame fails capture.
The probe supports bounded primitives, strings, enums, arrays and simple
Kotlin data classes. Long and floating-point values are strings. Unsupported
locals may be omitted. Unsupported required arguments or results fail capture.
Limits include eight helper files per revision, eight stack frames, 256
nonterminal events per invocation, 256 pairs and 8 MiB per trace or recording.

## Record a Kotlin diff on the JVM

Use **`olef review record`** to turn a trusted Git change into an offline
walkthrough. The command discovers the changed function, compiles both
committed versions in temporary directories, supplies sample arguments and
records line hits, locals and return values using the JVM debugger.

**Only record code you trust.** The JVM runs each revision with your host
permissions, including file and network access. A temporary directory
provides build separation and no security sandbox. For an untrusted change,
use the [offline simulator](#simulate-a-kotlin-diff-offline) or import a
trusted recording. The artifacts contain every selected source file,
arguments and observed values. Recording stops when redaction is enabled.

```bash
# Compare HEAD with its first parent in the current repository.
olef review record

# Compare a particular commit with its first parent in another repository.
olef review record abc1234 --repo /path/to/project

# Compare two commits and select one change from a larger diff.
olef review record 'main..feature' \
  --file src/commonMain/kotlin/Policy.kt --function onFailure \
  --inputs '{"retries":[2,3,4],"online":[true,false]}' --out-dir review
```

A single commit or `BASE..HEAD` selects committed snapshots. You can also
pass `--base` and `--head`. Olef leaves the working tree's source files
alone. If several functions qualify, it lists candidates before running any
code. Narrow the choice with `--file` or `--function`.

Open **`walkthrough.html`** in the output directory. The default location is
`olef-reviews/<short-head>-<function>/` under the current directory. The
`review_record` action reports the paths, commits, selected function, case count
and number of changed returns. The directory also contains `review.obr.json`
for compatible readers and `recording.json` for `review generate --recording`.
Choose a new `--out-dir` to keep multiple runs.

### Discover dependencies and step into helpers

```sh
# Preview the selected entry point and files without compiling or executing.
olef review record HEAD --step-into --dry-run

# Record a single commit or a range with automatic dependency discovery.
olef review record HEAD --step-into
olef review record 'main..feature' --step-into --function displayPrice \
  --inputs '{"receiver":["999.99","1000.00"],"currency":["USD","CAD"]}'
```

Olef indexes top-level declarations in each committed Git tree. Starting
with the selected source, it follows explicit imports, aliases, wildcard
imports, qualified references, same-package names and transitive references.
It reads complete files because the Kotlin compiler also needs declarations
outside the selected function. It ignores unstaged changes. A dependency can
be added, removed or moved between the two commits. The action's
`dependencies.base` and `dependencies.head` show the exact additional files
for each side. `includes` is their union.

Use **`--dry-run`** to inspect these paths before trusting them. This performs
source discovery only. It needs no Kotlin compiler, JDK or input samples.
Execution may still fail if dependencies are missing or sample values
are invalid. The JVM runs with your permissions.

- **`--step-into`** records direct calls to top-level functions and extensions
  in the selected files. Private and overloaded helpers are supported.
  Without this flag Olef still discovers files for compilation.
- **`--function`** selects a particular entry point. With `--step-into`, this
  can also be an unchanged top-level caller whose dependency changed. Use
  `--file` to narrow the choice or to select an unchanged private caller.
- **`--base-function`** specifies a differently named earlier entry point.
  With `--step-into` and no file filter, Olef can infer a replacement when
  another modified file switches explicit imports and changes just the
  callee on a matching line. Both functions must resolve uniquely in the
  same source file and accept matching inputs. The recorder invokes the
  entry points directly. It does not execute the surrounding application.
- **`--include path/to/Source.kt`** pins an additional repository-relative
  Kotlin source in both commits. Use it to resolve ambiguous symbols.
  Repeat as needed. **`--no-auto-include`** uses only the entry file and
  explicit includes. **`--isolate`** keeps only one declaration and conflicts
  with `--include` and `--step-into`.
- Each side supports eight additional sources with distinct filenames.
  The resolver uses Kotlin syntax and conventional source-set names. It
  does not evaluate Gradle module visibility, build flavors, generated
  sources or third-party dependencies. The entry name must identify one
  top-level JVM method across the selected files.

In the viewer, **Jump to call** selects an invocation by step, file and
function. **Next call** moves to the next recorded call. **Step into** shows
the helper's actual file, line and observed arguments. **Next** advances
one observation. **Step over** skips the call. **Step out** seeks the next
observation in the caller. One side may pause while the other runs a
different helper. Select a first difference to go straight to that step.

The limit is eight frames including the entry point and 256 observations
per invocation. Inlined calls have no distinct JVM frame. Indirect calls
through generated code, callbacks, concurrency, unsupported helper returns
and unmappable lines can prevent recording. The
Android walkthroughs in `samples/reviews/README.md` generate three examples.

### Data classes and arrays

Pass each object sample as a JSON object inside the parameter's array.
Supply every constructor field, including any nullable fields and fields
with defaults. The supported shape is a top-level Kotlin data class with a
single primary constructor and simple field names. Fields can contain
scalars, enums, nested data classes and JVM arrays such as `IntArray`.
Generic collections and arbitrary object graphs are outside this subset.

```json
{
  "station": [{
    "id": "E7",
    "radio": {"band": "UHF", "floor": 68, "powerCost": 4},
    "readings": [82, 57, 74]
  }]
}
```

The invocation creates real instances in the debuggee. Snapshots read
instance fields directly through JDI, including private fields, without
invoking application getters. Keep inputs small. Arrays and objects are
limited to 32 elements or fields and six levels of nesting. Each debugger
snapshot has a budget of 256 values. Unsupported locals may be omitted.
Unsupported returns stop the recording. The viewer lets you expand an
input, argument, local or result and compare individual fields.

OBRF 0.1 restricts selection controls to scalars. Olef encodes object
choices as JSON strings, lists their names in the recording's
`objectInputs` and exposes them under the optional
`https://olef.dev/obrf/object-inputs/1` extension. Observed objects and
arrays remain JSON structures in the standard row state and outcomes.

### What can run

- Use Git, JDK 21 (`java` and `javac`) and a local Kotlin compiler capable of
  targeting JVM 21. Olef checks `KOTLIN_CP` with `KOTLIN_STDLIB`, an installed
  compiler (`KOTLIN_HOME` or `kotlinc` on PATH), then locally cached Gradle
  compiler jars. It runs no Gradle tasks and fetches no dependencies.
- A changed, non-overloaded top-level function or extension must exist at the
  same path in both commits. Parameter names, order and scalar types must match.
  Supported inputs and returns include String, Boolean, Int, Long, Double,
  Float and nullable variants. A named parameter may also use a top-level
  enum in a compiled file. Supply its constant names as strings. Omitted
  enum inputs use all supported constants. Olef supplies an explicit value
  for every argument, including parameters with Kotlin defaults.
- By default each complete file must compile with the Kotlin standard
  library and the discovered or explicitly included sources. For a self-contained function in a file
  with unrelated platform imports, pass **`--isolate`**. Olef compiles just the original
  declaration, package and `kotlin.*` imports, retaining line numbers. It
  labels this in the evidence. Check for name resolution differences when
  using this option. Dependencies of the selected function still need to
  resolve. This is a JVM execution of Kotlin code, including eligible KMP
  common code. It does not run the Android or iOS app.
- Use `receiver` for an extension's first argument. For example,
  `--inputs '{"receiver":["1.20","-1.25","0.125"]}'` exercises a Double
  extension. Floating-point and Long values use strings in the document.
  Omitted inputs receive samples. Supply narrower arrays if their product
  exceeds 256 cases. Use only values the function can handle.

The recorder samples supported locals at the next distinct line breakpoint
and records the last line and actual method-exit value. Consecutive offsets
on one line collapse to one observation. A one-line expression may yield
only a return. Matching lines and local names guide alignment. Calls run in
sequence in one JVM per side, so use deterministic functions without shared
mutable state. Unsupported returns, uncaught exceptions, timeouts and
incomplete traces fail recording. No simulated cases are substituted.

## Simulate a Kotlin diff offline

`olef review generate` compares one top-level Kotlin function across two Git
commits. It reads the committed files directly, so uncommitted edits stay out
of the comparison. Generation needs Git and Olef. It runs entirely on the host
without building the app or running project code.

Suppose `onFailure` in `UploadPolicy.kt` changes the retry limit from
`retries < 3` to `retries <= 3`. Both revisions declare a Boolean
`val allowed` before the first guard.

```bash
olef review generate --base 'HEAD^' --head HEAD \
  --file src/main/kotlin/UploadPolicy.kt --function onFailure \
  --inputs '{"retries":[0,1,2,3,4],"online":[false,true]}' \
  --override allowed --out retry.obr.json --html retry.html
```

Open `retry.html` in a browser. The first case with different returns opens
automatically. Step with **Back** and **Next** or the left and right arrow keys.
Changing any input restarts at the first step. A blank side means that revision
has no event at that step. **Next change** cycles through cases whose return
values differ.

The optional `--override` adds three choices for one unconditional Boolean
local. **As computed** preserves its value. Forcing `false` or `true` on both
sides takes effect immediately before the step after the assignment. The
original assignment stays visible. This example generates 30 pairs. With
three retries and an online connection, forcing `false` shows whether the
changed return depends on `allowed`.

### Inputs and limits

- `--repo` defaults to the current directory. `--file` is relative to the
  repository root and must exist at both revisions. Use a slash-separated
  path with letters, digits, dots, underscores, hyphens or tildes.
  `--head` defaults to `HEAD`.
- Both revisions must have the same parameter names, order and types.
  Supply arrays of distinct JSON values with `--inputs`. For omitted parameters
  the samples are `false` and `true` for Boolean, −1 through 5 for Int, and
  `"ab"`, `"a"` and `""` for String. Nullable types also include `null`.
  The product of all choices, including overrides, can contain up to 256 pairs.
- The simulator supports expression bodies, inferred `val` bindings,
  `if (condition) return value` guards and a final return. Expressions can use
  simple literals and names, parentheses, integer comparisons, equality,
  Boolean operators, String `.length` and `s.codePointCount(0, s.length)`.
  A chain of `&&` or `||` in the final result steps through its operands in
  short-circuit order. Unsupported calls, loops and ambiguous declarations
  fail generation.
- Olef assumes valid Kotlin with standard JVM types and operations. It does
  no project-wide type or symbol resolution. Events are paired by source order,
  giving priority to identical checks and same-name bindings. Review both
  sides when expressions move. Equal sampled outcomes cannot establish
  equivalence for all inputs.

The **Open Behavioral Review Format (OBRF) 0.1** JSON stores the Git commit
IDs, UTF-8 source snapshots and SHA-256 hashes, input choices, ordered events
and return values. The built-in evaluator labels both sides **simulated**.
Imported captures use **recorded** evidence. The optional
HTML embeds the same data for offline playback. The CLI reports the number
of cases and changed outcomes as a `review_generate` action.

**Sharing** — Both files contain the complete source files and every supplied
input. Use synthetic values and check the files before sharing. Generation
stops if Olef redaction is enabled.

### Import a recorded walkthrough

When a top-level Kotlin function is outside the simulator's subset, a trusted
recorder can supply observations from both revisions. This also works for
extension functions. Collect the traces separately, then pass
`--recording capture.json` in place of `--inputs` and `--override`. Olef reads
the file locally and checks its source references. The recorder is responsible
for the accuracy of the events and the claim that the code ran.

The following example shows Olef's input to the generator. Replace the IDs,
hashes, and sample events with the actual capture. The output uses OBRF 0.1.

```json
{
  "file": "src/Policy.kt",
  "function": "check",
  "producer": "JVM recorder",
  "method": "JDI line breakpoints and method exits",
  "base": {"revisionId": "<full base commit>", "sha256": "<base file SHA-256>"},
  "head": {"revisionId": "<full head commit>", "sha256": "<head file SHA-256>"},
  "cases": [{
    "selection": {"count": 3},
    "base": {
      "steps": [{"line": 2, "anchor": "limit", "state": {"allowed": false}}],
      "returnLine": 3, "value": false
    },
    "head": {
      "steps": [{"line": 2, "anchor": "limit", "state": {"allowed": true}}],
      "returnLine": 3, "value": true
    }
  }]
}
```

- Hash the original Git file bytes. Each event and return must lie inside
  its active function. Lines start at one. Give comparable steps the same
  `anchor` on both sides. Use names starting with an ASCII letter and up to
  63 following ASCII letters, digits or underscores.
- Record the observed `state` after each step. An optional `decision` can be
  Boolean or a string. Observed values can include strings, safe integers,
  Booleans, null, arrays and objects.
  Encode decimals as strings and describe the encoding in `method`.
- Supply up to 256 unique selections using the same control names, with at
  most 16 controls and 256 steps per side per case. The recording limit is
  8 MiB. A selection with no matching pair stays unavailable. Only returns
  are supported in this importer.

For recorded calls, `baseFunction` optionally names the earlier entry point.
Each revision's optional `includes` maps additional source paths to Git blob
content SHA-256 hashes. Olef checks both revisions before importing. Each
nonterminal observation carries a `frame` with `stack` (outermost function
first) and `kind` (`line`, `call`, `enter` or `exit`). A `call` names a `callee`
and must be followed by its `enter`. For cross-file recording, `files` lists
the source basenames in stack order and `calleeFile` names the call target.
Older single-file recordings omit both fields. Olef resolves each step
against its own file and declaration before emitting the corresponding
OBRF artifact index. An `exit` carries the observed helper
result in `state.return`. The final return always belongs to the entry point.

OBRF 0.1 readers can replay the standard rows and scalar state directly.
Olef also stores the frame, start line and end line for each site under
`extensions["https://olef.dev/obrf/calls/1"][side][site]` for navigation.
The final site's kind is `return`.

## The agent debugger

Driving a UI tells an agent *what* happened on screen; debugging tells it
*why*. Olef hands a coding agent a live debugger as plain JSON, so when
a tap doesn't do what the agent expected, it can set a breakpoint and read the
actual program state instead of guessing from screenshots. Reads are bounded,
while attach, pause/resume/step, breakpoint/watch changes, and evaluation have
normal debugger side effects. It is a debugger control surface, not a remote
shell.

Two standalone engines sit behind the `debug` verbs, with no IDE involved:

- the [Java/Kotlin engine](#javakotlin-debugger-jdwp), which speaks JDWP to
  the app through the adb connection Olef already owns;
- the [native engine](#native-and-mixed-debugging), which drives the NDK's
  LLDB for C and C++ code.

`debug attach --mode java|native|mixed` picks them (`java` is the default,
or set `debug_mode` in config); `mixed` attaches both to one process. The
verbs:

- **`debug auto [app]`** — low-effort path: resolve an app alias/name/package,
  launch it, attach the debugger, then return a full snapshot.
- **`debug`** — attach to the running app; set breakpoints (line, exception,
  method, field watchpoint, and for native code function, address and data
  watchpoints; conditional and temporary) and owner-scoped, non-suspending
  logpoints; read the call stack, local variables, and watches;
  evaluate/inspect expressions (`this`, locals, fields, array indexes) and
  follow object handles while the session remains suspended. Treat evaluation
  as real debugger evaluation rather than assuming arbitrary expressions are
  side-effect-free. Requests are bounded — they return structured failure
  instead of blocking without a suspended frame.
- **`debug snapshot`** — one shot: device + build, foreground app, screen tree,
  screenshot, recent logcat, the live debugger stack / variables / breakpoints,
  and a bounded page of recent logpoint events in a single JSON object.
- **`debug record` / `debug replay`** — `record` writes a JSONL timeline of
  screen changes, lifecycle, logcat, debugger state and structured logpoint
  hits; `replay` runs a JSONL file of `action` events (taps, text, keys,
  swipes, drags). Record timelines hold no actions, so they don't replay.
- **`debug run-until-crash` / `step-until-screen-change` / `step-until-log`** —
  let the app run until something interesting happens, then return a full
  snapshot; crash waits emit parsed Java/native/ANR events and can write local
  bundles.
- **`debug clients`** — the device's debuggable processes and the sessions
  attached to them.
- **`debug native` / `debug tombstones`** — native readiness, registers,
  memory, disassembly, modules, symbols, instruction stepping, and tombstone
  files (see [native and mixed debugging](#native-and-mixed-debugging)).
- **`debug coroutines`** — conservative suspended-state coroutine insight
  without arbitrary code execution. (For whole-process coroutine dumps from a
  *running* app with no debugger attached, use `runtime coroutines`;
  `runtime attach --startup --restart --coroutine-probes` tracks from process
  start.)
- **`layout`** — UI-tree snapshots and diffs, enriched with Compose source
  locations, semantics, and recomposition counters from the Olef runtime
  (debuggable apps; attached on demand). Pass `--project-root` so nodes
  resolve to files.

Each engine runs in a small per-process daemon (`~/.olef/debug/<serial>/`
for JDWP, `~/.olef/native/<serial>/` for LLDB) that holds the session,
so verbs in later commands find it again; `debug detach` ends it and resumes
the app. The daemons run on macOS, Linux and Windows hosts. A daemon takes CLI
requests over a `0600` unix socket, or on Windows over a loopback port whose
per-daemon secret is kept in an owner-only file under `~/.olef`.

Sessions follow the same device ownership as every other driver command (see
[sessions](sessions.md)): attach and verbs that change the process (pause,
step, breakpoints, launch) need the reservation's `--session` token when a
device is reserved, and another driver gets `device_reserved`. Read-only
debugger verbs (`debug status`, `stack`, `variables`, ...) keep working while
another command runs, such as a `ui tap` blocked on an app stopped at a
breakpoint; debugger verbs that need the device lock wait up to 10 s for it.

A tap on an app stopped at a breakpoint (or with a busy main thread) cannot be
confirmed: after about 4–5 s `ui tap` returns `tap_unconfirmed`, with
`input_delivered` unknown and `app_unresponsive: true`. The click is queued
and may still run once the app resumes, so do not repeat it blindly; check
`debug status` first.

`olef doctor --json` (add `--app <pkg>` or configure an app) has two
advisory checks. `debugger`: whether this host can run the daemon, whether the
device's adb `jdwp` service answers, the API level, whether the app is
debuggable and who holds it. `native`: whether an NDK with LLDB is found and
whether it has an `lldb-server` for the app's ABI. Neither attaches anything.

<a id="standalone-debugger-no-android-studio"></a>

## Java/Kotlin debugger (JDWP)

`debug attach` (default `--mode java`) debugs the app directly over JDWP
through adb: no IDE, no plugin, no port forwards. JDWP allows one debugger per
process, so Olef's debugger and another debugger, such as Android
Studio's, cannot attach to the same process at once. Android Studio is still
a fine IDE to use alongside; it is just not an Olef backend.

What works:

- `attach`/`detach`/`sessions`/`status`, `pause`/`resume`/`step-*`,
  `continue-until`, `stack`, `threads`, `variables`, `eval`, `inspect`, object
  handles, `watch` (path expressions; `watch add --invoke` allows method
  calls, evaluated only at breakpoint or step stops), and the
  composed `auto`, `snapshot`, `record`, `run-until-crash`, `step-until-log`,
  and `step-until-screen-change`. Stepping the main thread cannot redraw the
  screen, so `step-until-screen-change` steps out to framework code, lets the
  app run, and pauses as soon as a screenshot hash changes
  (`mode: run_to_frame`).
- Line breakpoints resolved from your project sources (lambdas included;
  `--variant outer|lambda` picks the enclosing method or the innermost
  lambda, and a line with no such location reports
  `pending_reason: no_location_for_variant`), exception breakpoints, conditions,
  pass counts, temporary/disabled breakpoints, and
  [logpoints](#non-suspending-logpoints).
- Method breakpoints, set as line breakpoints at the method's first line and
  at each return. Kotlin property watches use the getter/setter. A field
  with no setter (a private property, a Java field) is watched at the
  instructions that write it (`--access`: read it), found in the app's dex
  files: the daemon pulls the APK once (`pm path`, cached by hash under
  `~/.olef/debug/<serial>/apk-cache/`) and sets a line breakpoint at
  each write in every class as it loads, with no slowdown; the breakpoint
  reports `strategy: write_sites` and its `sites` (class, method, line).
  `break field --accept-slowdown` sets a real field watch for a bounded
  `--duration-ms` (it slows the whole app while armed). A delegated property
  (`by mutableStateOf`, `by lazy`) keeps the getter/setter even then: its
  field holds the delegate and is never reassigned, so a field watch would
  not fire; the breakpoint's `note` says so.
- Startup code: `debug attach --wait-for-launch --package <pkg> --break
  File.kt:LINE` (or `debug auto --from-start --break …`) restarts the app
  under the debugger and installs breakpoints before the first line runs.
  `--break-exception CLASS` there stops only on exceptions app code does not
  catch (like `break exception --caught false`).
  With several launcher activities, pass `--launch-activity .Main`; otherwise
  the root of the app's last task (else the first launcher) is started and
  the result warns. A process launched this way raises no ANR dialog while
  stopped. Ctrl-C during the launch restores the debug-app setting and stops
  the waiting process.
- `run-until-crash` stops on an uncaught exception with the throwing frame
  and its locals still live, before the process dies.
- `debug coroutines snapshot` lists coroutines process-wide (name,
  dispatcher, state, suspended continuations) from a stopped session (pause
  first), read from fields only; coroutines running app code are listed
  first under `--limit`. The first snapshot of a session scans the loaded
  classes; later ones reuse that scan (`discovery.cached`). Add `--invoke`,
  at a breakpoint or step stop, to read each continuation's source line
  through `getStackTraceElement()` (bounded to 64 calls and 2 s; a `debug
  pause` stop reports `needs_event_stop`).

A bare name in an `eval`/`inspect`/`watch` path, a condition, or a log
expression resolves the way source does: a local first (an inlined Kotlin
`it\1` slot answers to `it`), then a field of `this` (inherited fields too),
then a static field of the frame's declaring class (a companion `const val`
included). The result says which one matched as `root_scope` (`local`,
`this_field`, `static_field`, ...), with `root_declaring_class` for fields; an
unknown name fails with the visible locals and the nearest field names.

Method calls are opt-in. Reads (fields, locals, array items, Kotlin
properties with a backing field) never run app code. `--invoke` on `eval`,
`inspect`, conditions, and logpoints allows getters, `toString()`, and other
calls (single-threaded, bounded by `--timeout-ms`); the catalog marks it as
a device mutation. Invocation needs a thread stopped by a breakpoint or step,
not by `debug pause`.

Limits:

- Attaching to an app that is already running keeps Android's ANR timers:
  with input pending, a stop raises "Application Not Responding" about 15 s
  later, and nothing on the device suppresses it safely. A session suspended
  for more than about 4 s warns; while it stays suspended the daemon checks
  `dumpsys window`/`dumpsys activity processes` every 2 s and reports
  `anr: {dialog, not_responding, since}` with a warning in `status`, `stack`,
  and `variables`. It never taps the dialog (Close App kills the app). For a
  long inspection run `debug attach --relaunch --package <pkg>`: it detaches,
  force-stops the app, and starts it again under the debugger with the
  session's line and exception breakpoints (plus any `--break` flags). That
  resets the app's state (`relaunch.app_state_reset`), and a process started
  that way has no ANR timers.
- Compose layout data (`layout`, `ui dump --deep`) does not come from the
  debugger: it comes from the runtime agent (`runtime attach`).
- Expressions use the deterministic path grammar (plus comparisons and, with
  `--invoke`, calls), not Kotlin compiled by an IDE.
- Field watches and method-exit events deoptimize the whole app; the
  defaults avoid them and the opt-in reports the cost.
- macOS, Linux or Windows hosts; Android 9 (API 28) or newer; debuggable apps
  (`android:debuggable`, i.e. debug builds). Only processes adbd lists on its
  `jdwp` service can be attached; a release build reports
  `process_not_debuggable`.

## Native and mixed debugging

`debug attach --mode native` debugs an app's C and C++ code with the NDK's own
LLDB; `--mode mixed` attaches the native engine and the Java engine to the
same process. The examples below use the Native Lab in the sample app
(`samples/shadowdroid-test-app`, activity `.NativeLabActivity`, C++ under
`app/src/main/cpp/`, package `io.github.andriyo.shadowdroid.sample`).

### Requirements

- An Android NDK on the host. Olef looks in `OLEF_NDK`,
  `ANDROID_NDK_HOME`, `ANDROID_NDK_ROOT`, `ANDROID_NDK`, then the newest
  `<sdk>/ndk/<version>`. Install one with
  `sdkmanager "ndk;30.0.16248370"`. It provides LLDB and the `lldb-server`
  for each device ABI.
- A debuggable app: the engine copies `lldb-server` into the app with
  `run-as`, which Android allows only for debuggable builds.
- macOS, Linux or Windows hosts.

`debug native status` reports readiness without attaching: the NDK, an
`lldb-server` for the app's ABI, debuggability, the local symbol files it
found, and tombstones on the device. `doctor --app <pkg>` has the same
advisory `native` check.

```bash
olef debug native status --package io.github.andriyo.shadowdroid.sample
```

### Attaching

Attach to the running app:

```bash
olef debug attach --mode native --package io.github.andriyo.shadowdroid.sample
```

Or start it under the debugger, so breakpoints are in place before its code
runs. `--wait-for-launch` starts the app under `am set-debug-app -w`; LLDB
attaches while the app waits, sets the breakpoints, then the Java engine
attaches (mixed) or the wait is released (native). `--break FILE:LINE` is
repeatable and goes to the engine its file belongs to: `.c`, `.cc`, `.cpp`,
`.cxx`, `.h`, `.hpp` and other C/C++ files to the native engine, `.kt` and
`.java` to the Java engine. `--break-function NAME` sets a native function
breakpoint; `--break-exception CLASS` stays Java.

```bash
olef debug attach --mode mixed --wait-for-launch \
  --package io.github.andriyo.shadowdroid.sample \
  --launch-activity .NativeLabActivity \
  --break field_lab_native.cpp:109 --break NativeLab.kt:32
```

A native session has the id `lldb:<serial>:<pid>` (a Java one
`jdwp:<serial>:<pid>`); `debug status` and `debug sessions` list both.
`debug detach` of a native session also detaches the Java session on the same
pid. A native session ends when its process dies.

### Symbols

The engine matches unstripped libraries to the loaded ones by ELF build-id.
Gradle outputs under the project root (`build/intermediates/cxx/...` and
`merged_native_libs`) are found automatically, so pass `--project-root` or set
`project` in config. Point `--symbols` at other files: one unstripped `.so`, a
directory of them, or a directory with `<abi>/` subdirectories (repeatable).
`debug native modules` lists the loaded libraries with load address,
build-id, and whether symbols are loaded (`--all` adds system libraries,
`--filter` narrows by name). `debug native symbols <path>` loads symbols into
a running session.

### Breakpoints and logpoints

```bash
olef debug break line --file packet.cpp --line 26
olef debug break function --name fieldlab::fib --condition 'n == 0'
olef debug break address --address 0x7a3c41b2f0
olef debug break data --expression g_native_counter --access write
olef debug logpoint add --file packet.cpp --line 26 --expression sample
```

- `break line` takes C/C++ files in a native or mixed session, with
  `--condition` and `--temporary`. A line in a library that is not loaded yet
  stays pending (`bound: false`) and binds when the library loads (the Native
  Lab's "Load late library" button, `field_lab_late.cpp`).
- `break function` takes a C/C++ name (`fieldlab::fib`), or a regex with
  `--regex`; `--module lib.so` limits it to one library. Conditions and
  `--pass-count N` apply.
- `break address` stops at a code address.
- `break data` is a watchpoint: it stops when memory is written
  (`--access write`, the default), read (`read`), or either (`read-write`).
  `--expression` names a variable in scope or a global; `--address` watches an
  address instead; `--size` is at most 8 bytes. A watchpoint reports after
  the store, so the stop can be on the next line.
- `logpoint add` on a C/C++ line does not suspend the app. Its hits (for
  example `sample = 20`) go to `debug logpoint events`, `follow`, and the
  `watch` and `debug record` timelines, with the same schema as Java
  logpoints.

Native breakpoint ids are `nbp_N` (Java ones `bp_N`); `debug breakpoints`
lists them and `debug break remove --id nbp_1` removes one.

### Inspecting a stop

The usual verbs work on a native stop: `debug stack`, `threads`, `variables`
(C++ STL types are rendered), `eval`, `pause`, `resume`, `step-over`,
`step-in`, `step-out`, and `continue-until`. `debug eval` reads values through
LLDB; an expression that must run code in the app, such as
`packet.samples.size()`, fails with `invalid_expression` and a hint to add
`--invoke`.

```bash
olef debug stack --limit 4
olef debug variables --depth 0
olef debug eval packet.origin.station
olef debug native registers                  # --set floating for others
olef debug native memory --expression packet --count 16
olef debug native disassemble --count 8      # or --function / --address
olef debug native step-instruction           # --over steps over calls
```

`native memory` reads at most 4096 bytes (`--count`, default 64) from an
`--expression` or an `--address`. Pointer and register expressions such as
`'$pc'` use their value as the address; non-pointer variables read the object's
storage. Cast an integer address to `void*` to read what it points to.

### Crashes

`--signal-policy smart` (the default) passes every signal to the app
untouched, because ART uses SIGSEGV and SIGBUS itself for null checks and its
GC. A SIGSEGV that ART does not own stops at ART's `art_sigsegv_fault` hook,
and SIGABRT, SIGILL, SIGFPE and SIGSYS stop directly. Either way the session
stops at the faulting frame with `suspend_reason: "crash"` and a `signal`
object:

```json
{"suspend_reason": "crash",
 "position": {"source": "field_lab_native.cpp", "line": 48},
 "signal": {"number": 11, "name": "SIGSEGV", "code": 1, "fault_address": "0x0",
            "caught_at": "art_sigsegv_fault"}}
```

The frame's locals are still live. Resuming lets the app die; detaching lets
Android write its tombstone. `debug tombstones list` and
`debug tombstones pull --out <dir>` fetch the tombstone files.
`--signal-policy stop` also stops on every SIGSEGV as it is raised; use it for
diagnosis only, because it can disturb ART. `debug run-until-crash` waits for
native crashes too.

### Mixed mode

With both engines on one process, verbs route by themselves: a file
extension picks the engine for `break line` and `logpoint add`, a breakpoint
id (`nbp_N` or `bp_N`) for `break remove`, and a session id (`lldb:` or
`jdwp:`) for `--session`. The global `--engine java|native` picks one
explicitly. With none of these, the native engine answers while LLDB has the
process stopped or when no Java session exists, else Java.

While LLDB holds the process stopped, Java verbs fail fast with
`native_engine_stopped`: resume the native engine first. In the Native Lab,
"Native callback" calls from C++ into Kotlin's `describe()` and back, which
gives a mixed stack:

```bash
olef debug stack --engine java     # native_engine_stopped
olef debug resume --engine native  # runs on to NativeLab.kt:32
olef debug eval value --engine java
olef debug resume --engine java
```

A failed Java attach in mixed mode rolls back the native attach.
`debug snapshot`, `debug run-until-crash`, `debug auto`, `debug record` and
`watch` include the native engine.

### Long stops

Like the Java engine, a native stop in an app that was already running keeps
Android's ANR timers, and the session warns when Android may raise an ANR.
For a long inspection, start the app with `--wait-for-launch`: an app launched
under the debugger raises no ANR.

### Troubleshooting

- `OLEF_LLDB_TRACE=1` prints LLDB process events into the daemon log,
  `~/.olef/native/<serial>/<pid>.log`.
- `OLEF_LLDB_LOG=1` also writes LLDB's own gdb-remote packet log to
  `~/.olef/native/lldb-<pid>.log`. It is slow.

## Non-suspending logpoints

Logpoints observe a source line without leaving the app paused on successful
hits. They need only an attached session; a C/C++ line goes to the native
engine. The source must match the installed build. Conditions and expressions
run in the app's debugger context; with `--invoke` they can call code, mutate
state, block, or throw. Stack rendering and high-frequency hits add more
overhead. "Non-suspending" is not the same as free or side-effect-free.

| Command | Purpose |
| --- | --- |
| `debug logpoint add` | Add or update a line logpoint with `--expression`, `--log-message`, and/or `--log-stack`; optional `--condition`, `--pass-count`, `--temporary`, ownership, rate, and message-size bounds apply in the same operation. |
| `debug logpoint list` | List configured logpoints, optionally filtered by session, id, or owner. |
| `debug logpoint events` | Read one bounded page of structured hit events, optionally strictly after a paired `--after <cursor> --stream-id <stream_id>`. |
| `debug logpoint follow` | Follow new hits as JSONL; it starts at the live tail unless paired `--after` / `--stream-id` values or `--replay-existing` are supplied, and can stop by duration or event count. |
| `debug logpoint remove` | Remove one Olef-owned logpoint when its id and owner match. |
| `debug logpoint clear` | Remove only Olef-owned logpoints in the requested owner scope. |

On the Java engine, `debug logpoint add` validates the condition and
expression before the logpoint is armed. A validation or configuration
failure leaves no new logpoint and an existing one unchanged. At least one of
`--expression`, `--log-message`, or `--log-stack` is required. `--force` skips
set-time expression validation; a bad expression can then fail at runtime, where the
failure is recorded as an `evaluation_error` event and the app keeps running.
Use it deliberately because evaluation can still have side effects.
`--temporary` keeps the first hit, then removes the logpoint.

Each hit is a structured event with a monotonic cursor plus logpoint, source,
debugger-session/device, and ownership context. The payload's `message` joins
the optional default hit message, the expression output, and an optional
rendered stack in one string; they are not promised as separately parsed
fields. `debug snapshot` includes a bounded recent page; `debug record` and
`watch` interleave hits as ordered timeline records; the dedicated `events`
and `follow` commands support narrower session/id/owner filters.

The history is bounded and kept by the debugger daemon. Pages report a
`stream_id` and `oldest_cursor`, `latest_cursor`, and `next_cursor`; `--after`
means strictly newer than that cursor. Cursors belong to one stream, so
resuming requires both `--after <cursor>` and the page's
`--stream-id <stream_id>`. A one-shot read rejects a mismatched stream instead
of returning ambiguous events; a follower discards the mismatched page and
resets to the new live tail with a warning. Each daemon start is a new stream.
If a consumer falls behind the retained history, `overflowed:true`,
`evicted_total`, and a cursor-gap warning make the loss explicit. Bound hot
sites with `--condition`, `--pass-count`, or `--max-events-per-second` (Java
default 20, at most 100); page-level `rate_limited_total` reports suppressed
hits instead of allowing memory to grow without limit. `--max-message-chars`
marks oversized events with `message_truncated:true` and retains
`original_message_chars`; its supported range is 256 through 65,536. Global
`--redact` scrubs supported JSON/JSONL output, including snapshots and
recordings, but it cannot stop the expression from being evaluated.

Ownership is the cleanup boundary. The default is `olef`; concurrent
agents should use distinct `--owner` labels and pass the same label to `remove`
or `clear`. These lifecycle commands neither repurpose nor delete ordinary
breakpoints or logpoints owned by somebody else (`logpoint_not_owned`,
`logpoint_owner_mismatch`). Prefer them over generic `debug break remove` for
temporary agent instrumentation.

## Addressing multiple sessions

`debug sessions` (and `debug status`) report each session's device, stable
`id` (`jdwp:<serial>:<pid>` or `lldb:<serial>:<pid>`), and current numeric
index. Prefer `--session <id>`; the index remains available for convenience
but can change as sessions start/stop. Global `-d <serial>` selects that
device's session when no explicit session is supplied. `debug clients` lists
the device's debuggable processes and the sessions attached to them.

## Graceful degradation

Everything degrades gracefully: with no debugger attached, the device and UI
commands still work. Without an NDK only native debugging is unavailable, and
`debug native status` and `doctor` say what is missing. Layout enrichment
needs a debuggable app, not a debugger.
Run `olef debug --help` and `olef layout --help` for the live
command surface.
