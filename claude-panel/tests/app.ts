/**
 * The app beneath the mod in a test: the verifier's API answered from the fixture (one
 * synthetic batch, synth-000011 open in it), every request kept so a test can say what the
 * mod asked for. A test has no network, files or processes: these hooks stand for them.
 */
import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

import type { BatchDoc, Draft, LogEntry, OpenDoc } from '../types'
import { BATCH, BATCHES, BUNDLED, CATALOG, FIELDS, PROPOSAL, SESSION } from './fixture'

/**
 * What a test changes in the app: a private set (its password, and the names it offers once
 * unlocked), the local configuration's password file, and the batch's documents as the app
 * lists them (the fixture's rows, renamed, given another origin or left out: synthetic data
 * posing as real, as the web app's own private-set tests do).
 */
export type FakeOptions = {
  privateSet?: { password: string; documents: string[] }
  localPassword?: string
  rows?: (row: BatchDoc) => BatchDoc | null
}

export type Sent = { method: string; path: string; body: unknown }

export const DOC_ID = PROPOSAL.document.id
export const BATCH_ID = BATCH.batch.id
export const TECHNICIAN = SESSION.technician.name

/** A blank page, 43 by 61 pixels: the shape of a real one, a twenty-fifth of its size. */
export const PAGE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAACsAAAA9AQMAAAAOHAIFAAAAA1BMVEX4+vxG9aiyAAAADklEQVQY02NgGAVDBAAAAasAAfbU988AAAAASUVORK5CYII='

export const PANE = {
  plugin: 'verificador',
  component: 'Pane',
  requestId: 'verificador',
  props: { title: 'Verificador', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

/** A request that would decide on a document, or throw work away: no tool may send one. */
export const deciding = (s: Sent) =>
  /\/(approve|reject)$/.test(s.path) || (s.method === 'DELETE' && /^\/api\/(batches|session)\b/.test(s.path))

/** The app's hooks; `registered` collects the tools the mod registers. */
export function fakeApp(on: On, registered: string[] = [], options: FakeOptions = {}): Sent[] {
  const sent: Sent[] = []
  let created = false
  let unlocked = false
  const row = options.rows ?? ((r: BatchDoc) => r)
  const batch = { ...BATCH, documents: (BATCH.documents as BatchDoc[]).map(row).filter((r): r is BatchDoc => r !== null) }
  const proposal = { ...PROPOSAL, document: row(PROPOSAL.document as BatchDoc) ?? PROPOSAL.document }
  mock.store(on)
  mock.clock(on)

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => {
    registered.push(e.name)
    return { value: { tool: `mcp__verificador__${e.name}` } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('schema/fields.json')) return { value: JSON.stringify(FIELDS) }
    if (e.path.endsWith('samples_real/volante-real/password') && options.localPassword !== undefined) return { value: options.localPassword }
    return { deny: 'no such file in a test' }
  })
  // A page is a small blank PNG, fetched by curl (no stream in a test); no ImageMagick, so
  // the page is shown without its box and a crop is the whole page.
  on('process.run', (_, e) => {
    const fetching = e.argv[0] === 'bash' && /curl/.test(e.argv[2] ?? '')
    return { value: { exitCode: fetching ? 0 : 1, stdout: fetching ? PAGE_PNG : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  on('http.fetch', (_, e) => {
    const url = new URL(e.url)
    const method = e.init?.method ?? 'GET'
    const body = typeof e.init?.body === 'string' && e.init.body ? JSON.parse(e.init.body) : undefined
    const path = url.pathname
    sent.push({ method, path: path + url.search, body })
    const reply = (value: unknown, status = 200, headers: Record<string, string> = {}) => ({
      value: { status, ok: status < 400, headers, text: JSON.stringify(value) },
    })
    const lockedAt = '2026-12-18T10:00:00.000Z'

    if (path === '/api/session') {
      if (method === 'DELETE') return reply({ ...SESSION, technician: null }, 200, { 'set-cookie': 'civ_technician=; Max-Age=0, civ_sandbox=; Max-Age=0' })
      if (method === 'POST') {
        const id = (body as { technician: string }).technician
        const technician = SESSION.technicians.find(t => t.id === id) ?? null
        return reply({ ...SESSION, technician }, 200, { 'set-cookie': `civ_technician=${id}; Path=/; SameSite=Lax, civ_sandbox=test-sandbox; Path=/; HttpOnly` })
      }
      return reply(SESSION)
    }
    if (path === '/api/bundled') {
      const set = options.privateSet
      if (!set) return reply(BUNDLED)
      const info = (name: string) => ({ name, pages: 1, scanned: true, handwritten: null, language: null, template: null })
      return reply({ ...BUNDLED, privateSet: { unlocked }, ...(unlocked ? { private: set.documents.map(info) } : {}) })
    }
    if (path === '/api/private-set' && method === 'POST') {
      if (!options.privateSet) return reply({ error: 'not found' }, 404)
      if ((body as { password?: string }).password !== options.privateSet.password) return reply({ error: 'wrong password' }, 403)
      unlocked = true
      return reply({ unlocked: true })
    }
    if (path === '/api/batches' && method === 'POST') {
      created = true
      const name = (body as { name?: string }).name
      return reply({ batch: { ...BATCH.batch, name: name || BATCH.batch.name } })
    }
    if (path === '/api/batches') return reply({ batches: created ? BATCHES.batches.filter(b => b.id === BATCH_ID) : [] })
    if (path === `/api/batches/${BATCH_ID}`) return method === 'DELETE' ? reply({ deleted: true }) : reply(batch)
    if (path === `/api/documents/${DOC_ID}/proposal`) return reply(proposal)
    if (path === `/api/documents/${DOC_ID}/open`) return reply({ document: { ...proposal.document, state: 'in_verification', lockedBy: 'T01', lockedAt } })
    if (path === `/api/documents/${DOC_ID}/release`) return reply({ released: true })
    if (path === `/api/documents/${DOC_ID}/approve` || path === `/api/documents/${DOC_ID}/reject`) return reply({ next: null })
    if (path === `/api/documents/${DOC_ID}/fusion`) {
      const chosen = (body as { links: Record<string, string | null> }).links
      const links = Object.fromEntries(
        Object.entries(PROPOSAL.proposal.fused.links).map(([k, l]) => [k, k in chosen ? { ...l, status: chosen[k] ? 'linked' : 'none', recordId: chosen[k], chosen: true } : l]),
      )
      return reply({ fused: { ...PROPOSAL.proposal.fused, links }, records: PROPOSAL.records, tests: PROPOSAL.proposal.tests })
    }
    if (path === '/api/lis/search') {
      const kind = url.searchParams.get('kind')
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      return reply({ results: Object.values(PROPOSAL.records).filter(r => r.kind === kind && r.title.toLowerCase().includes(q)) })
    }
    if (path === '/api/catalog') return reply({ results: CATALOG.results, names: { ...PROPOSAL.codes, ...CATALOG.names } })
    return reply({ error: `not found: ${method} ${path}` }, 404)
  })
  return sent
}

/** The mod's shared values as it last wrote them: a test's `$` reads no state, so it watches the writes. */
export type Seen = { logs: Record<string, LogEntry[]>; doc: OpenDoc | null; draft: Draft | null }

export function watch(on: On): Seen & { allLogs: () => LogEntry[] } {
  const seen: Seen = { logs: {}, doc: null, draft: null }
  on('state.set', (_, e, next) => {
    const w = e as unknown as { plugin: string; key: string; value: { value: unknown } }
    if (w.plugin === 'verificador' && (w.key === 'logs' || w.key === 'doc' || w.key === 'draft')) {
      ;(seen as Record<string, unknown>)[w.key] = w.value.value
    }
    return next(e)
  })
  return Object.assign(seen, { allLogs: () => Object.values(seen.logs).flat() })
}
