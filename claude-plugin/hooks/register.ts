import type { Register } from 'claude-code'

// The Olef plugin's MCP tools: mcp__plugin_olef_olef__<tool>.
const PREFIX = 'mcp__plugin_olef_olef__'

type Device = { serial: string; avd?: string; viewerUrl?: string }
type Timer = { cancel: () => void }
type Session = {
  device?: Device
  poll?: Timer
  /** The agent panel's hub, from the `agent_panel` tool's `panel_url`. */
  panel?: { base: string; token: string }
  panelPoll?: Timer
}
type Json = Record<string, unknown>

/** The tool's JSON result: the first parseable object in its text. */
function parse(text: string | undefined): Json | undefined {
  if (!text) return undefined
  for (const chunk of text.split('\n')) {
    const at = chunk.indexOf('{')
    if (at < 0) continue
    try {
      const value = JSON.parse(chunk.slice(at))
      if (value && typeof value === 'object') return value as Json
    } catch {
      // not this line
    }
  }
  return undefined
}

/** The `app_apply` result in a Bash run of `olef app apply` (its last JSON line). */
export function applyResult(text: string | undefined): Json | undefined {
  if (!text) return undefined
  const lines = text.split('\n').reverse()
  for (const line of lines) {
    const at = line.indexOf('{')
    if (at < 0) continue
    try {
      const value = JSON.parse(line.slice(at))
      if (value && typeof value === 'object' && value.cmd === 'app_apply') return value as Json
    } catch {
      // not this line
    }
  }
  return undefined
}

/** A shell command that runs `olef … app apply`. */
export function runsApply(command: unknown): boolean {
  return typeof command === 'string' && /\bolef\b[^|;&\n]*\bapp\s+apply\b/.test(command)
}

/** The status line: the device and what it last did. */
// biome-ignore lint: `$` is the engine's
function setStatus($: any, text: string): void {
  $.ui.status(text)
}

/** What Claude is asked when the person runs `/device show`. */
export const SHOW_PROMPT = 'Show me the Android device in the viewer so I can see and use it.'

function label(device: Device | undefined): string {
  return device ? `📱 ${device.avd ?? device.serial}` : '📱'
}

function seconds(ms: unknown): string {
  return typeof ms === 'number' ? `${(ms / 1000).toFixed(1)} s` : ''
}

function buildOutcome(value: Json): string {
  switch (value.action) {
    case 'hot': return 'applied in place'
    case 'restart_activity': return 'applied, activity restarted'
    case 'reinstall': return 'reinstalled'
    case 'none': return 'nothing to apply'
    default: return String(value.action ?? 'built')
  }
}

/** Update the status line and raise toasts for one finished Olef call. */
// biome-ignore lint: `$` and the result are the engine's, typed by the engine
function react($: any, session: Session, tool: string, action: string | undefined, ran: any): void {
  if (!ran || ran.deny) return
  const text: string | undefined = typeof ran.text === 'string' ? ran.text : undefined
  const value = parse(text)

  if (ran.isError || value?.ok === false) {
    const message = text ?? ''
    if (message.includes('consent_required')) {
      $.ui.toast('Claude is waiting for you: click "Let Claude use it" in the device viewer')
      setStatus($, `${label(session.device)} · waiting for your OK in the viewer`)
    } else if (message.includes('device_reserved')) {
      $.ui.toast('Another Claude session or tool is using this device')
    } else if (tool === 'build') {
      setStatus($, `${label(session.device)} · build failed`)
    }
    return
  }
  if (!value) return

  if (typeof value.device === 'string' && (tool === 'boot' || action === 'attach' || !session.device)) {
    // A cloud serial can even reuse a previous loopback port. Each
    // successful attach or boot owns its viewer and display name.
    session.device = {
      serial: value.device,
      avd: typeof value.avd === 'string' ? value.avd : undefined,
      viewerUrl: typeof value.viewer_url === 'string' ? value.viewer_url : undefined,
    }
  }
  if (tool === 'control' && action === 'detach') {
    setStatus($, `${label(session.device)} · released`)
    session.device = undefined
    return
  }
  if (tool === 'boot' || (tool === 'control' && action === 'attach')) {
    setStatus($, `${label(session.device)} · attached`)
  }
  if (tool !== 'build') return

  const timings = (value.timings ?? {}) as Json
  setStatus($, `${label(session.device)} · ${buildOutcome(value)} ${seconds(timings.total_ms)}`.trim())
  const crash = value.crash as Json | undefined
  const composeError = value.compose_error as Json | undefined
  if (crash || value.app_alive === false) {
    const root = (crash?.root_cause ?? crash) as Json | undefined
    const what = root?.exception ? `${root.exception}${root.message ? `: ${root.message}` : ''}` : 'it stopped running'
    $.ui.toast(`App crashed after the build: ${what}`)
  } else if (composeError) {
    $.ui.toast(`The change throws while composing: ${composeError.exception}: ${composeError.message}`)
  } else if (Array.isArray(value.failed_requests) && value.failed_requests.length) {
    const first = value.failed_requests[0] as Json
    const what = first.status ? `${first.status}` : String(first.error ?? 'failed').slice(0, 60)
    const more = value.failed_requests.length > 1 ? ` (+${value.failed_requests.length - 1} more)` : ''
    $.ui.toast(`Request failed during the build: ${first.method ?? ''} ${String(first.url ?? '').slice(0, 80)} → ${what}${more}`)
  }
  // A reinstall is routine, not an error: the status line says it, and the
  // viewer's Builds tab says why.
}

/** The viewer's base URL and token, from `http://127.0.0.1:PORT/#t=TOKEN`. */
function viewer(device: Device | undefined): { base: string; token: string } | undefined {
  const url = device?.viewerUrl
  if (!url) return undefined
  const [base = '', hash] = url.split('#')
  const token = /(?:^|&)t=([0-9a-f]+)/.exec(hash ?? '')?.[1]
  return token ? { base: base.replace(/\/$/, ''), token } : undefined
}

/** The hub's base URL and token from an agent panel link (`…/agent#t=TOKEN&d=DRAFT`). */
export function panelHub(url: unknown): { base: string; token: string } | undefined {
  if (typeof url !== 'string') return undefined
  const [path = '', hash] = url.split('#')
  const token = /(?:^|&)t=([0-9a-f]+)/.exec(hash ?? '')?.[1]
  const base = path.replace(/\/agent\/?$/, '')
  return token && base !== path ? { base, token } : undefined
}

/** What the person did in the agent panel, taken from the hub (each a prompt for the chat). */
// biome-ignore lint: `$` is the engine's
async function takePanelResults($: any, hub: { base: string; token: string }): Promise<string[]> {
  const res = await $.http.fetch(`${hub.base}/api/panel/results`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pane-token': hub.token },
    body: JSON.stringify({ op: 'take' }),
  })
  if (!res.ok) return []
  const results = (parse(res.text)?.results as Json[] | undefined) ?? []
  return results.map(r => r.prompt).filter((p): p is string => typeof p === 'string' && p.length > 0)
}

/** One call to the viewer's local server (`/api/annotations`, `/api/steps`). */
// biome-ignore lint: `$` is the engine's
async function viewerCall($: any, device: Device, path: string, op: string): Promise<Json | undefined> {
  const v = viewer(device)
  if (!v) return undefined
  const res = await $.http.fetch(`${v.base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pane-token': v.token, ...(['list', 'peek'].includes(op) ? { 'x-olef-passive': '1' } : {}) },
    body: JSON.stringify({ serial: device.serial, op }),
  })
  if (!res.ok) return undefined
  return parse(res.text)
}

// biome-ignore lint: `$` is the engine's
const notesCall = ($: any, device: Device, op: string) => viewerCall($, device, '/api/annotations', op)

/**
 * Send in the viewer is the person's own prompt. Submitted as theirs, Claude
 * Code shows it as typed, without the frame it puts around a message a
 * plugin sends; a host that won't take it as theirs gets it as the plugin's.
 */
async function sendAsUser($: any, text: string) {
  try {
    await $.prompt.submit({ text, asUser: true })
  } catch {
    await $.prompt.submit({ text })
  }
}
// biome-ignore lint: `$` is the engine's
const stepsCall = ($: any, device: Device, op: string) => viewerCall($, device, '/api/steps', op)

/**
 * Text from the device's UI (or typed into it) as one quoted, escaped token:
 * a label can't break out of its line in a prompt submitted as the user's.
 */
function quoted(value: unknown): string {
  const text = String(value)
  return JSON.stringify(text.length > MAX_QUOTED ? `${text.slice(0, MAX_QUOTED)}…` : text)
}
const MAX_QUOTED = 200

/** A note's comment on one line. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** What it points at: the selector's text, else "area" / "element". */
function target(n: Json): string {
  const sel = (n.selector ?? {}) as Json
  const text = sel.text ?? sel.text_inside ?? sel.desc ?? sel.rid ?? (n.texts_inside as Json[] | undefined)?.[0]
  return typeof text === 'string' ? quoted(text) : String(n.kind ?? 'element')
}

/** Pending annotations, one line each: what, where in the code, the ask. */
export function notesContext(items: Json[]): string {
  const lines = items.map(n => {
    const src = (n.source as Json[] | undefined)?.find(s => s.file)
    const at = src ? ` (${src.name}, ${src.file}${src.line ? `:${src.line}` : ''})` : ''
    // A View-based screen's file is its layout; this is the code using it.
    const code = (n.used_in as Json[] | undefined)?.[0]
    return `${n.n}. ${target(n)}${at}${code ? `, used in ${code}` : ''}: ${oneLine(String(n.comment ?? '')) || '(no comment)'}`
  })
  return ['Device annotations (screens with numbered notes, selectors and source: `annotations` tool):', ...lines].join('\n')
}

/** Recorded steps, one line each, for the prompt "Make a test" submits. */
export function stepsPrompt(steps: Json[]): string {
  const lines = steps.map((s, i) => {
    const sel = (s.selector ?? {}) as Json
    const what = sel.text ?? sel.text_inside ?? sel.desc ?? sel.rid
    switch (s.action) {
      case 'tap':
      case 'long_press':
        return `${i + 1}. ${s.action === 'tap' ? 'tap' : 'long-press'} ${what ? quoted(what) : `${Number(s.x_dp)},${Number(s.y_dp)} dp`}`
      case 'type':
        return `${i + 1}. type ${quoted(s.text)}`
      case 'key':
        return `${i + 1}. press ${String(s.name).replace(/[^A-Za-z0-9_]/g, '')}`
      case 'swipe':
        return `${i + 1}. swipe ${JSON.stringify(s.from_dp)} → ${JSON.stringify(s.to_dp)} dp`
      default:
        return `${i + 1}. ${String(s.action).replace(/[^A-Za-z0-9_-]/g, '')}`
    }
  })
  return ['Make a UI test from my recorded steps (details: `recording` tool):', ...lines].join('\n')
}

export const register: Register = on => {
  const session: Session = {}

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'device',
      description: 'The Android device Claude is using; `/device show` opens the device viewer',
      argumentHint: '[show]',
    })
    return next(e)
  })

  on('command.run', { command: 'device' }, async ($, e) => {
    const device = session.device
    if (e.args.trim() === 'show') {
      if (device?.viewerUrl) return { text: `Viewer: ${device.viewerUrl}` }
      // Not from here: this hook holds the turn the prompt would wait on.
      try {
        $.clock.after(0, () => $.prompt.submit({ text: SHOW_PROMPT, asUser: true }))
      } catch {
        return { text: 'Ask Claude to show you the device.' }
      }
      return { text: 'Asking Claude to open the device viewer…' }
    }
    if (!device) {
      return { text: 'No Android device in this session yet. Ask Claude to run the app; `/device show` opens the device viewer.' }
    }
    const lines = [`${label(device)} (${device.serial})`]
    lines.push(device.viewerUrl ? `Viewer: ${device.viewerUrl}` : 'No viewer open: `/device show` opens one.')
    return { text: lines.join('\n') }
  })

  // Pending annotations ride along with the next prompt, whatever it says.
  on('prompt.submit', async ($, e, next) => {
    const device = session.device
    if (!device?.viewerUrl) return next(e)
    let items: Json[] = []
    try {
      items = ((await notesCall($, device, 'peek'))?.items as Json[] | undefined) ?? []
    } catch {
      // the viewer is gone; the prompt goes as typed
    }
    if (session.device !== device || !items.length) return next(e)
    return next({ ...e, context: [...(e.context ?? []), notesContext(items)] })
  })
    // Display only: if this hook fails, the prompt goes as typed.
    .catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const command = (e as unknown as Json).command
    // Working through the CLI: `olef app apply` still updates the status line.
    if (e.tool === 'Bash' && runsApply(command)) {
      setStatus($, `${label(session.device)} · building…`)
      const ran = await next(e)
      try {
        const value = applyResult(typeof ran?.text === 'string' ? ran.text : undefined)
        if (value) react($, session, 'build', undefined, { text: JSON.stringify(value) })
        else setStatus($, `${label(session.device)} · build failed`)
      } catch {
        // display only
      }
      return ran
    }
    if (!e.tool.startsWith(PREFIX)) return next(e)
    const tool = e.tool.slice(PREFIX.length)
    const args = e as unknown as Json
    const action = typeof args.action === 'string' ? args.action : undefined
    if (tool === 'build') setStatus($, `${label(session.device)} · building…`)
    const ran = await next(e)
    // The agent panel: what the person creates or saves there comes back
    // as their message (the hub queues it only for a click in the panel).
    if (tool === 'agent_panel') {
      try {
        const hub = panelHub(parse(typeof ran?.text === 'string' ? ran.text : undefined)?.panel_url)
        if (hub) {
          session.panel = hub
          if (!session.panelPoll) {
            session.panelPoll = $.clock.every(1500, async () => {
              const current = session.panel
              if (!current) return
              try {
                for (const prompt of await takePanelResults($, current)) await sendAsUser($, prompt)
              } catch {
                // the hub is gone or busy; try again next period
              }
            })
          }
        }
      } catch {
        // no timers here: the panel then shows the message to copy
      }
      return ran
    }
    // Display only: nothing here may change or fail the tool's result.
    try {
      react($, session, tool, action, ran)
    } catch {
      // ignore
    }
    // While a device is attached, "Send to Claude" in the viewer submits a
    // prompt. The hub sets `send_requested` only for the person's click on
    // Send (a one-time ticket the page gets from that click), never for a
    // call with the viewer token alone, which Claude has too.
    if (session.device?.viewerUrl && !session.poll) {
      try {
        session.poll = $.clock.every(1500, async () => {
          const device = session.device
          if (!device) return
          try {
            const notes = await notesCall($, device, 'list')
            if (session.device !== device) return
            if (notes?.send_requested === true) {
              await notesCall($, device, 'ack_send')
              if (session.device !== device) return
              // The prompt.submit hook attaches the notes themselves.
              await sendAsUser($, 'Address my device annotations.')
              return
            }
            const pending = await stepsCall($, device, 'peek')
            if (session.device !== device) return
            if (pending?.send_requested === true) {
              const steps = await stepsCall($, device, 'list')
              if (session.device !== device) return
              if (Array.isArray(steps?.steps)) {
                await stepsCall($, device, 'ack_send')
                if (session.device !== device) return
                await sendAsUser($, stepsPrompt(steps.steps as Json[]))
              }
            }
          } catch {
            // the viewer is gone or busy; try again next period
          }
        })
      } catch {
        // no timers here (a test host): Send in the viewer then needs a prompt
      }
    } else if (!session.device?.viewerUrl && session.poll) {
      session.poll.cancel()
      session.poll = undefined
    }
    return ran
  })
    // Display only: if this hook fails, the call runs (or its settled result replays) as is.
    .catch(($, e, next) => next(e))
}
