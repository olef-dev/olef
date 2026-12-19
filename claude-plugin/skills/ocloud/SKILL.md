---
name: ocloud
description: >-
  Use the Olef 4 `ocloud` CLI and `olef-mcp` (`olef-cloud` MCP server) for Olef
  Cloud: sign in, check status, review and answer the approval inbox, manage
  and reach workspaces (create, start/stop, link, run, pull, ssh, forward,
  preview, desktop, network, hosts), orchestrate agents and conversations,
  attach managed Android emulators, and scaffold, plan and apply declarative
  Blueprints (`olef.toml`). Also scopes, flows, deferred gates, leases,
  artifacts, secrets, billing holds and tokens. Use whenever the user asks about
  Olef Cloud, their inbox or approvals, a cloud workspace, a cloud agent or
  conversation, managed Android emulator, or a Blueprint.
---

# Olef Cloud (`ocloud` & `olef-mcp`, Olef 4)

The `ocloud` package installs both the standalone `ocloud` CLI (no `olef`
needed) and the `olef-mcp` stdio MCP server (`olef-cloud` in `.mcp.json`),
which reads the saved `ocloud login` session (`ocloud.json`) or `OLEF_TOKEN`.
`ocloud` prints JSON by default (`--format text` for people); global flags go
before the command: `--url`, `--token` (`OLEF_TOKEN`), `--org` (`OLEF_ORG`),
`-q`. `ocloud commands --json` lists every command and flag;
`ocloud commands --guide primitives|blueprints|security|billing|agents|people`
goes deeper. Use `olef` for local or attached Android devices (`ocloud link`,
`run`, `workspace` operate on Linux cloud workspaces, while managed Android
emulators use `ocloud emulator attach`).

## Managed Android emulator (private pilot)

Check `ocloud emulator attach --help` first. If missing, check
`ocloud-pilot emulator attach --help` or the same binary under
`~/.local/bin/`. On the laptop confirm the help includes `--laptop`.
Use the verified binary for every `ocloud` command in that environment.
Check `adb version` there as well.
A personal pilot login and an enabled service are required on the laptop.
If the cell reports `emulator_unavailable`, stop and report that
limitation. Never substitute an operator tunnel or a local device.

- On the laptop, verify the intended installation and owner with
  `ocloud whoami`. Use `ocloud emulator ls` and `ocloud emulator get "$id"`
  to select the requested ready device by immutable `emu_` ID.

### Open a managed device on a Mac

For a local browser viewer, use one background Bash task in Claude Code.
Run the helper by absolute path from this skill directory. Add
`--pilot` only if you verified the binary in
`~/.local/bin/ocloud-pilot`.

```sh
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/ocloud/scripts/view.py" "$id"
```

The helper uses the saved login, starts its own laptop attachment and
runs `olef connect` and `olef pane` on that exact serial. It opens
the default browser without printing the private URL. Wait for
`viewer_opened=true` before reporting success. Closing a tab leaves the attachment active. Stop
the background task to release both processes, then check that the
reported serial has disappeared. ADB polling can keep a device billable.
Stopping the task leaves the device running until stopped separately
or a policy deadline.

Do not start another attachment for this viewer. For an installation
requiring a custom CA, an environment login, a different platform or an
embedded MCP viewer, follow the manual steps below.

### Manual attachment

- For a manual laptop connection, keep
  `ocloud emulator attach "$id" --laptop --json` running.
  For an installation with a private CA, the attach command accepts
  `--url "$origin" --ca-cert "$ca_file"` together. Use only an explicit
  trusted HTTPS origin and its operator-supplied CA. Verify support
  in help. This trust setting applies only to attach.
- For workspace access, the same owner opens **Linked devices** on
  a running personal cloud workspace with no preinstalled agents.
  Choose **Link device**, check the workspace, device and expiry, and
  have the owner approve only if every process there is trusted.
  **Authorized** grants permission. Inside the workspace keep
  `ocloud emulator attach "$id" --json` running without `--laptop`.
  Keep owner credentials out of the guest. **Revoke** ends workspace
  access independently of the laptop.
- Each attachment has its own local serial. Wait for `connected=true`,
  verify `device_id` and use that record's exact `serial` in the same
  environment. Other processes there can control the device. ADB polling
  counts as activity and can keep charges running.

### Show a managed device

Use a clean viewer session. If an earlier attachment exists, finish
your own previous viewer and tunnel first or use a separate fresh
session. Preserve other people's sessions. A loopback port can be
reused after a run. Treat every new attachment as a new device.

Keep the laptop tunnel running. Check `adb -s "$serial" get-state`
and use only that serial, even if physical devices are present. For a
screenshot, use `olef -d "$serial" ui screenshot screen.png`.
Choose one viewer for a live screen.

- In a session with Olef MCP, call `control` with `action: "attach"`
  and `device` set to the exact laptop serial. Verify the returned
  device matches before opening the loopback `viewer_url`. In Claude
  Desktop use `preview_start`. In Codex use the in-app browser.
  On exit or failure, call `control` with `action: "detach"` and the
  same serial for the attachment you opened. Confirm release before
  reusing the viewer. If release fails, report it and start the next
  attachment in a fresh session.
- For CLI-only viewing in a clean local session, run
  `olef -d "$serial" connect` then `olef -d "$serial" pane`.
  Open its verified loopback address directly in the local browser.
  Stop that pane with Ctrl-C on exit or failure.

Keep tokens, viewer URLs and connection output private. Never send
them to a remote browser. After viewer cleanup end your own foreground
`ocloud` attachment with Ctrl-C. Leave the ADB server running.
Avoid `olef disconnect` during ordinary cleanup because it stops
device services used by other clients. A lost link requires a fresh
explicit attach. The cloud device keeps running until an explicit
stop or a policy deadline. Never start a device implicitly.

### Explicit owner start and stop

Use these commands only if this binary supports them and the owner asks
for the operation. Run them with the owner's laptop session. Keep quote
files private. For a stopped device check that get lists `start` in
`allowed_actions`. Review the exact quote with the owner before any paid
start. The quote includes the compute reservation, storage target and
relay rates. Each new action needs a unique idempotency key.

```sh
umask 077
ocloud emulator quote-start "$id" --json > "$quote_file"
ocloud emulator start "$id" --quote-file "$quote_file" --idempotency-key "$start_key" --json
ocloud emulator get "$id" --json
ocloud emulator stop "$id" --generation "$generation" --operation-id "$operation_id" --idempotency-key "$stop_key" --json
```

Use the exact generation and operation ID from the intended start receipt
or its matching `run` in get. A receipt confirms acceptance only. Check
get for ready or stopped. If a response is lost, check status first and
retry only the same inputs and key. Never retarget a stop to a later run.

## Sign in and check

```bash
ocloud whoami          # who the saved token belongs to; fails when signed out
ocloud login           # browser sign-in at app.olef.dev (PKCE), saves the session
ocloud status          # control plane and org summary
ocloud doctor          # control plane, token, local host, edge checks
ocloud logout          # revoke and forget the saved session (--local: forget only)
```

Run `ocloud whoami` first. If it fails, ask the user before `ocloud login`;
it opens a browser they must complete (`--no-open` prints the URL instead).
Never ask for or type their password. `ocloud people invite <email>` prints a
single-use invite code for someone else (ask first).

## People and orgs

```bash
ocloud org ls | use <org>                        # your orgs; switch this CLI session
ocloud people ls [--removed]                     # people in your org, with roles
ocloud people invite <email> [--scope <team>] [--role member|admin] [--email-link]
ocloud people move <email> --scope <team>        # owners/admins
ocloud people role <email> admin|member [--scope <team>]
ocloud people remove <email>                     # yourself: leave the org
ocloud invites ls | revoke <invite_id>
```

Owners and admins sit at the org root, members in team scopes below it; only
owners manage admins. A change to someone's role or team signs them out of
that org. Ask the user before inviting, moving or removing anyone.
`ocloud commands --guide people` has the details.

## Inbox: approvals waiting on the user

```bash
ocloud inbox [--scope-id <scope>]          # pending Deferred gates
ocloud deferred get <deferred_id>          # what one is asking
ocloud deferred complete <deferred_id> --sha256 <hash> --value '{"approved":true}'
ocloud deferred cancel <deferred_id> --reason "<why>"
```

Show the user what a gate approves and get their explicit answer before
`complete` or `cancel`; never approve on your own. `--sha256` must match the
gate's bound hash.

## Workspaces & file sync

```bash
ocloud workspace ls [--deleted]
ocloud workspace get <ws>
ocloud workspace create <name> [--size small|medium|large] [--image general|desktop] [--tier auto|microvm|kvm] [--wait]
ocloud workspace start <ws> | stop <ws> [--cold] | delete <ws> | undelete <ws_id>
ocloud workspace snapshot <ws> [name] | snapshots <ws> | snapshot-rm <ws> <snapshot> | restore <snapshot> --name <new>
ocloud link <ws> [--yes] [--no-push]           # link folder to /home/olef/<folder>
ocloud run [ws] [--no-push] [--force] -- <cmd>...  # push linked folder (unless --no-push) and run command
ocloud pull <paths>...                          # pull paths from linked workspace copy
ocloud unlink
ocloud cp [-r] <src> <dst>                      # copy files (`<ws>:<path>` on one side)
ocloud ssh <ws> [-- <cmd>...]                   # interactive shell or `-- cmd`
ocloud ssh-config                               # write Host olef-<name> entries
ocloud forward <ws> <port>[:<local>]            # forward 127.0.0.1:<local> to workspace port
ocloud preview create <ws> <port> | ls <ws> | rm <ws> <preview>  # HTTPS preview link (12 h)
ocloud desktop <ws> [--vnc [--port 5900] [--take]]  # console desktop URL or local VNC tunnel
ocloud network get [--workspace <ws>|--scope ~] | presets | check <ws> <host> | log <ws> [--blocked]
```

MCP (`olef-cloud` via `olef-mcp`): `list_workspaces`, `create_workspace`,
`start_workspace`, `stop_workspace`, `open_preview`, `open_desktop`,
`get_network_policy`, `list_network_blocks`, `list_private_hosts`,
`request_network_access`. Note that `olef-mcp` deliberately has no shell-exec
tool; use `ocloud run` or `ocloud ssh` for workspace commands.

## Agents & workspace conversations

```bash
ocloud agent ls | show <agent>
ocloud agent create <name> --harness claude-code|codex|antigravity [--scope <scope>|me]
ocloud agent run <agent> "<prompt>" [--repo <owner/repo>] [--branch <b>]
ocloud agent runs [--agent <agent>] | show-run <run> | logs <run> [--follow] | report <run>
ocloud agent say <run> "<msg>" | answer <run> "<answer>" | stop <run>
ocloud conversation deployments --workspace <ws> | new --workspace <ws> --deployment <d>
ocloud conversation send --workspace <ws> <id> "<msg>" --wait | show --workspace <ws> <id>
```

MCP (`olef-cloud`): `list_agents`, `list_agent_runs`, `get_agent_run`,
`start_agent_run`, `stop_agent_run`, `answer_agent_question`,
`list_workspace_conversations`, `get_workspace_conversation`,
`send_workspace_conversation`. Ask the user before starting billable agent runs
or granting triggers.

## Blueprints (`olef.toml`)

Repeatable cloud setup is declarative:

```bash
ocloud init ./my-team --name my-team     # olef.toml + schemas/ + prompts/
ocloud plan ./my-team                    # verify, list actions, upfront µUSD cost; no side effects
ocloud apply ./my-team --unsigned-local  # a Blueprint the user wrote locally
ocloud apply ./my-team --manifest olef.manifest.json --approval approval.json  # a signed one
ocloud destroy                           # tear down what olef.state.json tracks
ocloud export ./my-team --out ./spec     # spec only (no state or data)
```

`<spec>` is a folder holding `olef.toml` or the file itself. State lives in
`olef.state.json` (`--state`), the lock in `olef.lock.json`. Always show
`plan` output and get the user's OK before `apply` or `destroy`: they spend
money and change shared resources. Signed modules: `ocloud module ls`,
`ocloud module verify <spec> --manifest <m> --approval <a>`;
`ocloud rollout eval <spec>` replays a candidate revision before rollout.

## Primitives

| Primitive | Commands |
|---|---|
| Scope | `ocloud scope ls \| get \| create \| close \| grants \| grant \| revoke` |
| SharedFlow | `ocloud flow ls \| create \| emit <flow> --payload <json> \| collect <flow> [--after-seq N] [--follow] \| launch-in \| collectors \| cancel-collector` |
| Deferred | `ocloud deferred ls \| get \| create \| await \| await-all \| await-any \| complete \| cancel` |
| Lease | `ocloud lease ls \| acquire \| renew \| release` |
| Workspace | `ocloud workspace ls \| get \| create \| start \| stop \| delete \| undelete \| snapshot \| restore \| set \| tiers` |
| Artifact | `ocloud artifact ls \| put --file <f> \| get` |
| Secret | `ocloud secret ls \| set <name> --value-stdin \| get \| revoke` |
| Model keys | `ocloud model-key ls \| set --provider <p> --value-stdin \| rm \| models` |
| Billing | `ocloud billing holds \| hold <id> \| draws` |
| Token | `ocloud token ls \| create \| revoke` |

Tracing and ops: `ocloud trace <trace_id>`, `ocloud metrics`. Self-hosted
workspace hosts: `ocloud host setup|serve|ls|status|set|drain|undrain|remove|uninstall`.
MCP artifact & primitive tools: `olef_status`, `olef_metrics`, `olef_inbox`,
`olef_flow_emit`, `olef_deferred_get`, `olef_deferred_complete`, `olef_hold_get`,
`olef_blueprint_plan`, `olef_blueprint_apply`, `olef_blueprint_destroy`,
`list_artifacts`, `list_artifact_outputs`, `get_artifact_info`, `preview_artifact`,
`read_artifact_range`, `get_artifact_usage`.

## Guardrails

- Ask before anything that signs in, spends money, approves or cancels a gate,
  closes a scope, creates or revokes tokens, or runs `apply` / `destroy`.
- Secret values go in on stdin or from a file (`--value-stdin`,
  `--value-file`), never as an argument and never inside `olef.toml`.
