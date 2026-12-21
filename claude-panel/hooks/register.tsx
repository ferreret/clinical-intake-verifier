/**
 * The verifier as a Claude Code panel, driven by chat and voice (docs/claude-panel.md).
 *
 * - `/verificador` opens the panel: the screen.
 * - The model's tools (tools.ts) are the remote: what the technician says, Claude applies.
 * - Approving, rejecting, deleting a batch and starting from scratch are the panel's buttons
 *   alone (actions.ts): no tool reaches them, and while the panel is open a shell command
 *   that would decide on a document through the API is refused too.
 *
 * Registered at every session start, never only in an interactive one: the desktop app, and
 * the voice call with it, starts the session as the SDK does (not interactive, no screen at
 * first, its screen attached later), and a guard there would hide the panel. What needs a
 * screen (following a batch being read, renewing a document's lock) runs only while the panel
 * is open.
 */
import type { EngineInterface, Register, Timer } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { ctxOf, poll, renewLock, ensureSession, loadBatches, notice } from './actions'
import { PANE, renderPane } from './pane'
import { runTool, TOOL_NAMES, TOOLS, type Answer } from './tools'
import type { Specs } from './work'

// The shared values this file reads or writes (state.ts says why each file declares its own).
const batchesAtom = atom({ plugin: 'verificador', key: 'batches' } as const, [], { shape: 'batches-1' })
const openAtom = atom({ plugin: 'verificador', key: 'open' } as const, false, { shape: 'open-1' })
const talkAtom = atom({ plugin: 'verificador', key: 'talk' } as const, { asked: null, answer: null, thinking: false }, { shape: 'talk-1' })

/** What the technician said, as the panel quotes it: a message the app wraps (`<…>`) is not theirs to quote. */
function askedOf(text: string): string | null {
  // By voice, what was said comes after the app's notes: a reminder, and a line that says it
  // was spoken. Quote what was said.
  const said = text.replace(/^(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+/, '').replace(/^\s*Spoken on a voice call\b[^:\n]*:\s*/, '')
  const t = said.replace(/\s+/g, ' ').trim()
  return t && !t.startsWith('<') ? t.slice(0, 240) : null
}


type $ = EngineInterface

const PREFIX = 'mcp__verificador__'
const TOOL_PATTERN = new RegExp(`^(${PREFIX})?(${TOOL_NAMES.join('|')})$`)
const LOCK_RENEW_MS = 5 * 60 * 1000
const NOT_YOURS = 'Aprobar, rechazar y borrar son botones del panel del verificador: los pulsa el técnico, no Claude.'

/** A shell command that would decide on a document, or delete, through the app's API. */
export function decidesThroughApi(command: string): boolean {
  if (/\/api\/documents\/[^\s'"]*\/(approve|reject)\b/.test(command)) return true
  return /(-X\s*|--request[\s=]+|method\W+)DELETE\b/i.test(command) && /\/api\/(batches|session)\b/.test(command)
}

type Options = Record<string, unknown>

// The module's own: a reload starts them over, and session.start picks the timer up again.
let specs: Specs | null = null
let timer: Timer | null = null
let renewedAt = 0

/** While the panel is open: follow what is being read, and keep the document's lock. */
function follow($: $, options: Options) {
  if (timer) return
  renewedAt = Date.now()
  timer = $.clock.every(2000, () => {
    void (async () => {
      const batches = await read($, batchesAtom)
      const ctx = await ctxOf($, options)
      if (batches.some(b => b.states.queued + b.states.extracting > 0)) await poll($, ctx).catch(() => undefined)
      if (Date.now() - renewedAt > LOCK_RENEW_MS) {
        renewedAt = Date.now()
        await renewLock($, ctx).catch(() => undefined)
      }
    })()
  })
}

async function openPane($: $, options: Options, placement?: 'full') {
  const placed = await $.ui.open({ id: PANE, title: 'Verificador', ...(placement ? { placement } : {}) })
  if (!(await read($, openAtom))) await update($, openAtom, () => true)
  follow($, options)
  return placed
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'verificador', description: 'Abre el panel del verificador de peticiones clínicas (datos sintéticos, y un volante real anonimizado); «ampliar» lo abre en toda la ventana' })
    for (const tool of TOOLS) {
      await $.tool.register({ ...tool.spec, isDeferred: options.deferTools === true })
    }
    try {
      specs = (await ctxOf($, options)).specs
    } catch {
      specs = null
    }
    // A reload while the panel was open: it keeps following.
    if (await read($, openAtom)) follow($, options)
    return next(e)
  })

  // `/verificador ampliar` asks for the whole window, as the panel's «Ampliar» does: a command
  // the person types is theirs to ask with.
  on('command.run', { command: 'verificador' }, async ($, e) => {
    const placed = await openPane($, options, /ampl|full|grande|entera/i.test(e.args ?? '') ? 'full' : undefined)
    const ctx = await ctxOf($, options)
    specs = ctx.specs
    try {
      await ensureSession($, ctx)
      await loadBatches($, ctx)
      return { text: placed.isPlaced ? 'Panel del verificador abierto.' : 'Panel del verificador listo: se verá cuando haya pantalla.' }
    } catch (err) {
      await notice($, ctx, (err as Error).message, 'error')
      return { text: `El panel está abierto, pero la aplicación no contesta: ${(err as Error).message}` }
    }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    timer?.cancel()
    timer = null
    await update($, openAtom, () => false)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    // After a reload the module starts with no fields: read them here, or the open document
    // would draw as its batch until a tool ran.
    if (!specs) specs = await ctxOf($, options).then(c => c.specs, () => null)
    return renderPane($, $.ui.resolve(e), { columns: e.props.bodyColumns, rows: e.props.scroll?.bodyRows, placement: e.props.placement, surface: e.surface }, options, specs)
  })

  // The chat's last exchange, kept while the panel is open: «Ampliar» hides the chat, and a
  // technician working by voice still reads what was asked and answered, in the panel.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && (await read($, openAtom))) {
      const asked = askedOf(e.text)
      await update($, talkAtom, t => ({ asked: asked ?? t.asked, answer: asked ? null : t.answer, thinking: true }))
    }
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined && (await read($, openAtom))) {
      await update($, talkAtom, t => ({ ...t, answer: e.answer.trim() || t.answer, thinking: false }))
    }
    return done
  })

  on('tool.run', { tool: TOOL_PATTERN }, async ($, e) => {
    const name = String(e.tool).replace(PREFIX, '')
    const { tool: _tool, tool_use_id: _id, agentId: _agent, requestMeta: _meta, ...input } = e as unknown as Record<string, unknown>
    let answer: Answer
    try {
      const ctx = await ctxOf($, options)
      specs = ctx.specs
      // What the chat does shows in the panel at once: opened if it was not.
      if (!(await read($, openAtom))) await openPane($, options).catch(() => undefined)
      answer = await runTool($, ctx, name, input)
    } catch (err) {
      answer = { text: `No se pudo: ${(err as Error).message}.` }
    }
    return {
      result: answer.text,
      content: [
        { type: 'text', text: answer.text },
        ...(answer.images ?? []).map(png => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } })),
      ],
    }
  })

  // Deciding is a person's press in the panel: not a shell command either, while the panel is open.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if ((await read($, openAtom)) && decidesThroughApi(String(e.command ?? ''))) return { deny: NOT_YOURS }
    return next(e)
  }).catch(($, e, next) => (next.called ? next(e) : decidesThroughApi(String(e.command ?? '')) ? { deny: NOT_YOURS } : next(e)))
}
