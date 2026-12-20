/**
 * What the panel and the chat do, once: the model's tools and the panel's buttons both call
 * these, so a change made either way is the same change, logged with its author.
 *
 * Two of them are the panel's alone, by design (docs/claude-panel.md, "The rule"): deciding on
 * a document (approve, reject) and throwing work away (delete a batch, start from scratch).
 * No tool reaches them; `tools.ts` does not import them, and a test checks it.
 */
import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { Draft, LogEntry, OpenDoc, ProposalView, RecordKind, Screen, AppSession } from '../types'
import { AppError, appOf, baseOf, type App } from './app'
import { cropPicture, pagePicture, type Mark } from './images'
import {
  approvalOf,
  freshDraft,
  itemsOf,
  labelOf,
  lightOf,
  mayOpen,
  NOT_THE_REAL_ONE,
  pendingOf,
  REAL,
  REJECT_REASONS,
  relinked,
  server,
  specsFrom,
  type Item,
  type Specs,
} from './work'
import { EMPTY_SCREEN } from './state'

// The shared values this file reads or writes (state.ts says why each file declares its own).
const batchAtom = atom({ plugin: 'verificador', key: 'batch' } as const, null, { shape: 'batch-1' })
const batchesAtom = atom({ plugin: 'verificador', key: 'batches' } as const, [], { shape: 'batches-1' })
const cropAtom = atom({ plugin: 'verificador', key: 'crop' } as const, null, { shape: 'crop-1' })
const docAtom = atom({ plugin: 'verificador', key: 'doc' } as const, null, { shape: 'doc-1' })
const draftAtom = atom({ plugin: 'verificador', key: 'draft' } as const, null, { shape: 'draft-1' })
const logsAtom = atom({ plugin: 'verificador', key: 'logs' } as const, {}, { shape: 'logs-1' })
const pictureAtom = atom({ plugin: 'verificador', key: 'picture' } as const, null, { shape: 'picture-1' })
const screenAtom = atom({ plugin: 'verificador', key: 'screen' } as const, EMPTY_SCREEN, { shape: 'screen-1' })
const sessionAtom = atom({ plugin: 'verificador', key: 'session' } as const, null, { shape: 'session-1' })


type $ = EngineInterface

export type By = 'panel' | 'claude'
export type Ctx = { app: App; specs: Specs }

let specsCache: Specs | null = null

/** schema/fields.json, the one place the fields are configured: in the session's repository, or beside the mod's folder. */
async function specsOf($: $): Promise<Specs> {
  if (specsCache) return specsCache
  // The session's repository first: the mod may be read from a link, and the shell may have moved.
  const repo = await $.session.repo().catch(() => null)
  const places = [repo ? `${repo.root}/schema/fields.json` : null, `${$.plugin.root}/../schema/fields.json`, 'schema/fields.json']
  for (const path of places.filter((p): p is string => p !== null)) {
    try {
      specsCache = specsFrom(String(await $.fs.read(path)))
      return specsCache
    } catch {
      // the next place
    }
  }
  throw new Error('no se encuentra schema/fields.json: abre la sesión en el repositorio del verificador')
}

/**
 * The real volante's password, from the local configuration: the first line of the file in its
 * folder, outside git, that the app was started with (docs/claude-panel.md). Never from the
 * chat. Null when there is none.
 */
export async function realPassword($: $): Promise<string | null> {
  const repo = await $.session.repo().catch(() => null)
  const places = [repo ? `${repo.root}/${REAL.password}` : null, `${$.plugin.root}/../${REAL.password}`]
  for (const path of places.filter((p): p is string => p !== null)) {
    try {
      const first = String(await $.fs.read(path)).split(/\r?\n/)[0]?.trim()
      if (first) return first
    } catch {
      // not there: the next place
    }
  }
  return null
}

export async function ctxOf($: $, options: Record<string, unknown>): Promise<Ctx> {
  return { app: appOf($, baseOf(options)), specs: await specsOf($) }
}

function screenSet($: $, _ctx: Ctx, patch: Partial<Screen>) {
  return update($, screenAtom, s => ({ ...s, ...patch }))
}

export async function notice($: $, ctx: Ctx, text: string, tone: 'ok' | 'error' = 'ok'): Promise<void> {
  await screenSet($, ctx, { notice: { text, tone } })
}

// ---------------------------------------------------------------- who works

/** The technician the panel works as; the first one when none was picked yet, or the sandbox expired. */
export async function ensureSession($: $, ctx: Ctx): Promise<AppSession> {
  let s = await ctx.app.session()
  if (!s.technician) {
    const id = (await ctx.app.technicianId()) ?? s.technicians[0]?.id
    if (!id) throw new Error('la aplicación no ofrece ningún técnico')
    s = await ctx.app.pickTechnician(id)
  }
  await update($, sessionAtom, () => s)
  return s
}

export async function technicianName($: $, ctx: Ctx): Promise<string> {
  const s = (await read($, sessionAtom)) ?? (await ensureSession($, ctx))
  return s.technician?.name ?? 'el técnico'
}

/** Who a change is by: the technician in the panel, or Claude applying what the technician dictated. */
export async function authorOf($: $, ctx: Ctx, by: By): Promise<string> {
  const name = await technicianName($, ctx)
  return by === 'panel' ? `${name}, en el panel` : `Claude, dictado por ${name}`
}

/** One line of the change log: of the open document, or of the session when none is open. */
export async function log($: $, ctx: Ctx, by: By, what: string, item?: string, docId?: string | null): Promise<LogEntry> {
  const screen = await read($, screenAtom)
  const where = docId === undefined ? (screen.docId ?? '_') : (docId ?? '_')
  const entry: LogEntry = { at: new Date().toISOString(), by, who: await authorOf($, ctx, by), what, ...(item ? { item } : {}) }
  await update($, logsAtom, logs => ({ ...logs, [where]: [...(logs[where] ?? []), entry].slice(-200) }))
  return entry
}

// ---------------------------------------------------------------- batches

export async function loadBatches($: $, ctx: Ctx) {
  const { batches } = await ctx.app.batches()
  await update($, batchesAtom, () => batches)
  return batches
}

export async function showBatch($: $, ctx: Ctx, id: string) {
  await leaveDoc($, ctx)
  const detail = await ctx.app.batch(id)
  await update($, batchAtom, () => detail)
  await screenSet($, ctx, { batchId: id, docId: null, focus: null, page: 1, confirm: null, rejecting: false, touched: [] })
  return detail
}

export async function showBatches($: $, ctx: Ctx) {
  await leaveDoc($, ctx)
  await update($, batchAtom, () => null)
  await screenSet($, ctx, { batchId: null, docId: null, focus: null, confirm: null, rejecting: false, touched: [] })
  return loadBatches($, ctx)
}

export async function createBatch($: $, ctx: Ctx, by: By, provider: 'gemini' | 'local', name: string, documents: string[], privates: string[] = []) {
  const { batch } = await ctx.app.createBatch(provider, name, documents, privates)
  const count = documents.length + privates.length
  await log($, ctx, by, `Lote «${batch.name}» creado: ${count} ${count === 1 ? 'documento, leído' : 'documentos, leídos'} por ${provider === 'local' ? 'Qwen (modelo local)' : 'Gemini'}.`, undefined, null)
  await loadBatches($, ctx)
  await showBatch($, ctx, batch.id)
  return batch
}

/** The batch list and the open batch again, while something is being read. True while it still is. */
export async function poll($: $, ctx: Ctx): Promise<boolean> {
  const batches = await loadBatches($, ctx)
  const screen = await read($, screenAtom)
  if (screen.batchId) {
    const detail = await ctx.app.batch(screen.batchId).catch(() => null)
    if (detail) await update($, batchAtom, () => detail)
  }
  return batches.some(b => b.states.queued + b.states.extracting > 0)
}

// ---------------------------------------------------------------- the open document

export async function leaveDoc($: $, ctx: Ctx): Promise<void> {
  const doc = await read($, docAtom)
  if (doc?.since !== null && doc?.since !== undefined) await ctx.app.release(doc.view.document.id, doc.since).catch(() => undefined)
  await update($, docAtom, () => null)
  await update($, draftAtom, () => null)
  await update($, pictureAtom, () => null)
  await update($, cropAtom, () => null)
  await screenSet($, ctx, { docId: null, focus: null, rejecting: false, touched: [] })
}

const decidedText = (view: ProposalView, s: AppSession | null) => {
  const d = view.decision!
  const who = s?.technicians.find(t => t.id === d.technician)?.name ?? d.technician
  return d.decision === 'approved' ? `aprobado por ${who}` : `rechazado por ${who} (${d.reason ?? 'sin motivo'})`
}

/** Opens a document: locked to the technician, as the web screen does; read-only when decided or held by another. */
/** A document as its batch lists it (with where it comes from): from the batch on screen, or null. */
async function rowOf($: $, ctx: Ctx, docId: string): Promise<{ origin?: string; fileName: string } | null> {
  const shown = await read($, batchAtom)
  const there = shown?.documents.find(d => d.id === docId)
  if (there) return there
  const screen = await read($, screenAtom)
  if (!screen.batchId) return null
  const detail = await ctx.app.batch(screen.batchId).catch(() => null)
  return detail?.documents.find(d => d.id === docId) ?? null
}

export async function openDoc($: $, ctx: Ctx, docId: string, takeOver = false): Promise<OpenDoc> {
  // No real document but the real volante, checked on the batch's list before anything of it is
  // asked for; and again on the document itself, for one the list did not have.
  const row = await rowOf($, ctx, docId)
  if (row && !mayOpen(row)) throw new Error(NOT_THE_REAL_ONE)
  const view = await ctx.app.proposal(docId)
  if (!mayOpen(view.document)) throw new Error(NOT_THE_REAL_ONE)
  const current = await read($, docAtom)
  if (current && current.view.document.id !== docId) await leaveDoc($, ctx)
  const session = await read($, sessionAtom)
  let since: string | null = current?.view.document.id === docId ? current.since : null
  let readOnly: string | null = null
  if (view.decision) readOnly = decidedText(view, session)
  else {
    try {
      const r = await ctx.app.open(docId, takeOver)
      since = r.document.lockedAt ?? ''
    } catch (e) {
      if (!(e instanceof AppError) || e.status !== 409) throw e
      readOnly = server(e.message).replace(/^(.+) is verifying this document$/, '$1 lo está verificando')
      since = null
    }
  }
  const kept = await read($, draftAtom)
  const draft = kept && kept.docId === docId && !view.decision ? kept : freshDraft(view, ctx.specs)
  const doc: OpenDoc = { view, since, readOnly }
  await update($, docAtom, () => doc)
  await update($, draftAtom, () => draft)
  await screenSet($, ctx, { batchId: view.document.batchId, docId, page: 1, focus: null, confirm: null, rejecting: false, touched: [], notice: null })
  const detail = await ctx.app.batch(view.document.batchId).catch(() => null)
  if (detail) await update($, batchAtom, () => detail)
  await refreshPicture($, ctx)
  return doc
}

/** Renews the lock, as the web screen does every five minutes; learns if someone took the document over. */
export async function renewLock($: $, ctx: Ctx): Promise<void> {
  const doc = await read($, docAtom)
  if (!doc || doc.since === null || doc.view.decision) return
  try {
    const r = await ctx.app.open(doc.view.document.id)
    await update($, docAtom, d => (d ? { ...d, since: r.document.lockedAt ?? d.since } : d))
  } catch (e) {
    if (e instanceof AppError && e.status === 409) {
      await update($, docAtom, d => (d ? { ...d, since: null, readOnly: server(e.message) } : d))
    }
  }
}

export type Working = { doc: OpenDoc; draft: Draft; items: Item[] }

/** The open document and its work; throws, in words, when there is none. */
export async function working($: $, ctx: Ctx): Promise<Working> {
  const doc = await read($, docAtom)
  const draft = await read($, draftAtom)
  if (!doc || !draft) throw new Error('no hay ningún documento abierto: abre uno primero')
  return { doc, draft, items: itemsOf(doc.view, ctx.specs) }
}

/** As `working`, for a change: refused on a document that is decided or someone else's. */
export async function writable($: $, ctx: Ctx): Promise<Working> {
  const w = await working($, ctx)
  if (w.doc.readOnly) throw new Error(`el documento es de solo lectura: ${w.doc.readOnly}`)
  return w
}

/** What to draw for an item: its box, in its light. */
export function markOf(item: Item): Mark | null {
  return item.place ? { bbox: item.place.bbox, light: lightOf(item), exact: item.place.exact, label: labelOf(item) } : null
}

export async function refreshPicture($: $, ctx: Ctx): Promise<void> {
  const screen = await read($, screenAtom)
  const doc = await read($, docAtom)
  if (!doc) {
    await update($, pictureAtom, () => null)
    await update($, cropAtom, () => null)
    return
  }
  const id = doc.view.document.id
  const item = screen.focus ? itemsOf(doc.view, ctx.specs).find(i => i.key === screen.focus) : undefined
  const mark = item ? markOf(item) : null
  try {
    const picture = await pagePicture($, ctx.app, id, screen.page, mark && item?.place?.page === screen.page ? mark : null)
    await update($, pictureAtom, () => picture)
    const crop = mark && item?.place ? await cropPicture($, ctx.app, id, item.place.page, mark) : null
    await update($, cropAtom, () => crop)
  } catch (e) {
    await update($, pictureAtom, () => null)
    await notice($, ctx, `No se pudo traer la página: ${(e as Error).message}`, 'error')
  }
}

/** Puts an item in view: its page, its box, and its crop magnified. */
export async function focusItem($: $, ctx: Ctx, key: string | null): Promise<void> {
  const doc = await read($, docAtom)
  const item = key && doc ? itemsOf(doc.view, ctx.specs).find(i => i.key === key) : undefined
  await screenSet($, ctx, { focus: key, ...(item?.place ? { page: item.place.page } : {}) })
  await refreshPicture($, ctx)
}

export async function turnPage($: $, ctx: Ctx, page: number): Promise<number> {
  const doc = await read($, docAtom)
  const pages = doc?.view.proposal.prediction.pages.length ?? 1
  const to = Math.max(1, Math.min(pages, page))
  // Asked for a page, show it, a narrow panel too.
  await screenSet($, ctx, { page: to, showPage: true })
  await refreshPicture($, ctx)
  return to
}

/**
 * A change to the work on the open document, logged with its author, highlighted in the
 * panel. The one way the draft changes, from the chat or from the panel.
 */
export async function change($: $, ctx: Ctx, by: By, key: string, fn: (d: Draft) => Draft, what: string): Promise<Draft> {
  await writable($, ctx)
  const next = await update($, draftAtom, d => (d ? fn(d) : d))
  await log($, ctx, by, what, key)
  const doc = await read($, docAtom)
  const item = doc ? itemsOf(doc.view, ctx.specs).find(i => i.key === key) : undefined
  await screenSet($, ctx, { touched: [key], focus: key, ...(item?.place ? { page: item.place.page } : {}) })
  await refreshPicture($, ctx)
  return next!
}

/**
 * Links the document to a record (id), to none (null), or back to what the engine found
 * (undefined), and fuses it again, as the web screen does (page.tsx, relink).
 */
export async function relink($: $, ctx: Ctx, by: By, kind: RecordKind, id: string | null | undefined, what: string): Promise<OpenDoc> {
  const { doc, draft } = await writable($, ctx)
  const links = { ...draft.links }
  if (id === undefined) delete links[kind]
  else links[kind] = id
  const r = await ctx.app.fusion(doc.view.document.id, links)
  const nextDraft = { ...relinked(draft, doc.view, { fields: r.fused.fields, tests: r.tests }, id), links }
  const view: ProposalView = { ...doc.view, proposal: { ...doc.view.proposal, fused: r.fused, tests: r.tests }, records: { ...doc.view.records, ...r.records } }
  const next: OpenDoc = { ...doc, view }
  await update($, docAtom, () => next)
  await update($, draftAtom, () => nextDraft)
  await log($, ctx, by, what, `link:${kind}`)
  await screenSet($, ctx, { touched: [`link:${kind}`] })
  await refreshPicture($, ctx)
  return next
}

// ---------------------------------------------------------------- the panel's alone

/** After a decision: the batch's next document to verify, as the server says, or the batch. */
async function goOn($: $, ctx: Ctx, next: string | null, batchId: string) {
  // The server released the lock with the decision: nothing to release here.
  await update($, docAtom, d => (d ? { ...d, since: null } : d))
  await loadBatches($, ctx)
  if (next) await openDoc($, ctx, next)
  else await showBatch($, ctx, batchId)
}

/** Approve: the panel's button, never a tool. The server checks it all again. */
export async function approveFromPanel($: $, ctx: Ctx): Promise<void> {
  const { doc, draft } = await writable($, ctx)
  const left = pendingOf(doc.view, ctx.specs, draft)
  if (left.length > 0) {
    await notice($, ctx, `Aún no se puede aprobar: ${left.map(p => `${p.label} ${p.why}`).join('; ')}.`, 'error')
    return
  }
  const name = doc.view.document.fileName
  try {
    const r = await ctx.app.approve(doc.view.document.id, approvalOf(doc.view, ctx.specs, draft))
    await log($, ctx, 'panel', `Aprobado ${name}: los valores y códigos seleccionados, registrados en el LIS.`, undefined, doc.view.document.id)
    await log($, ctx, 'panel', `Aprobado ${name}.`, undefined, null)
    await goOn($, ctx, r.next, doc.view.document.batchId)
    await notice($, ctx, `Aprobado ${name}.`)
  } catch (e) {
    const problems = e instanceof AppError && Array.isArray(e.body.problems) ? (e.body.problems as string[]) : [(e as Error).message]
    await notice($, ctx, `No se aprobó: ${problems.map(server).join('; ')}.`, 'error')
  }
}

/** Reject, with one of the app's reasons and a note: the panel's button, never a tool. */
export async function rejectFromPanel($: $, ctx: Ctx, reason: string, note: string): Promise<void> {
  const { doc } = await writable($, ctx)
  if (reason === 'other' && !note.trim()) {
    await notice($, ctx, 'Con «Otro motivo» hace falta una nota.', 'error')
    return
  }
  const name = doc.view.document.fileName
  try {
    const r = await ctx.app.reject(doc.view.document.id, reason, note)
    const why = REJECT_REASONS.find(r => r.value === reason)?.label ?? reason
    await log($, ctx, 'panel', `Rechazado ${name}: ${why.toLowerCase()}${note.trim() ? `, «${note.trim()}»` : ''}.`, undefined, doc.view.document.id)
    await log($, ctx, 'panel', `Rechazado ${name}.`, undefined, null)
    await screenSet($, ctx, { rejecting: false, rejectNote: '' })
    await goOn($, ctx, r.next, doc.view.document.batchId)
    await notice($, ctx, `Rechazado ${name}.`)
  } catch (e) {
    await notice($, ctx, `No se rechazó: ${server((e as Error).message)}.`, 'error')
  }
}

/** Deletes the open batch, after the panel asked: the panel's button, never a tool. */
export async function deleteBatchFromPanel($: $, ctx: Ctx): Promise<void> {
  const screen = await read($, screenAtom)
  const batch = await read($, batchAtom)
  if (!screen.batchId || !batch) return
  try {
    await leaveDoc($, ctx)
    await ctx.app.deleteBatch(screen.batchId)
    await log($, ctx, 'panel', `Lote «${batch.batch.name}» borrado, con sus ${batch.documents.length} documentos y sus decisiones.`, undefined, null)
    await update($, batchAtom, () => null)
    await screenSet($, ctx, { batchId: null, confirm: null })
    await loadBatches($, ctx)
    await notice($, ctx, `Lote «${batch.batch.name}» borrado.`)
  } catch (e) {
    await screenSet($, ctx, { confirm: null })
    await notice($, ctx, `No se borró: ${server((e as Error).message)}.`, 'error')
  }
}

/** A new sandbox, everything before it gone: the panel's button, never a tool. */
export async function startOverFromPanel($: $, ctx: Ctx): Promise<void> {
  const tech = (await read($, sessionAtom))?.technician?.id ?? null
  await leaveDoc($, ctx)
  await ctx.app.startOver()
  await update($, batchesAtom, () => [])
  await update($, batchAtom, () => null)
  await update($, logsAtom, () => ({}))
  await screenSet($, ctx, { batchId: null, docId: null, confirm: null })
  const s = tech ? await ctx.app.pickTechnician(tech) : await ensureSession($, ctx)
  await update($, sessionAtom, () => s)
  await log($, ctx, 'panel', 'Empezado de cero: un espacio nuevo, sin lotes.', undefined, null)
  await notice($, ctx, 'Empezado de cero.')
}
