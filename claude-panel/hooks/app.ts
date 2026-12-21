/**
 * The app's API, as the panel calls it (docs/workflow.md, "API"): through the host's network,
 * with a cookie jar of its own. The panel is a client like the browser: it picks a technician,
 * gets a sandbox in replay mode, and names the technician on every call (x-technician), as
 * the web pages do.
 *
 * The jar is kept in `$.store`, which outlives the session: the panel's batches are still
 * there the next day, until its sandbox expires or the technician starts from scratch.
 */
import type { EngineInterface } from 'claude-code'

import type { BatchDetail, BatchSummary, Bundled, Candidate, Fused, Provider, ProposalView, RecordKind, RecordView, AppSession, TestLine } from '../types'

type $ = EngineInterface

const JAR = 'cookies'
const ACTING_HEADER = 'x-technician'

export class AppError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

/** Where the app answers: the userConfig option, without a trailing slash. */
export const baseOf = (options: Record<string, unknown>) => String(options.appUrl ?? 'http://localhost:3000').replace(/\/+$/, '')

async function jar($: $): Promise<Record<string, string>> {
  const stored = await $.store.get(JAR)
  return stored && typeof stored === 'object' ? (stored as Record<string, string>) : {}
}

/** The cookies a reply sets: several Set-Cookie headers may come joined by commas. */
export function setCookies(header: string | undefined): Record<string, string | null> {
  if (!header) return {}
  const out: Record<string, string | null> = {}
  for (const one of header.split(/,(?=\s*[A-Za-z0-9_-]+=)/)) {
    const [pair = '', ...attrs] = one.split(';')
    const eq = pair.indexOf('=')
    if (eq < 1) continue
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim()
    const expired = attrs.some(a => /^\s*max-age=0\s*$/i.test(a) || /^\s*expires=.*1970/i.test(a))
    out[name] = expired || value === '' ? null : value
  }
  return out
}

export type App = ReturnType<typeof appOf>

export function appOf($: $, base: string) {
  async function raw(path: string, init: { method?: string; body?: unknown } = {}, retried = false): Promise<unknown> {
    const cookies = await jar($)
    const headers: Record<string, string> = {}
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
    if (cookie) headers.cookie = cookie
    if (cookies.civ_technician && path !== '/api/session') headers[ACTING_HEADER] = cookies.civ_technician
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    let res
    try {
      res = await $.http.fetch(`${base}${path}`, {
        method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        timeoutMs: 30_000,
      })
    } catch {
      throw new AppError(0, `la aplicación no contesta en ${base}: arráncala con npm run dev en web/`)
    }
    const set = setCookies(res.headers['set-cookie'])
    if (Object.keys(set).length > 0) {
      const next = { ...cookies }
      for (const [k, v] of Object.entries(set)) {
        if (v === null) delete next[k]
        else next[k] = v
      }
      await $.store.set(JAR, next)
    }
    let body: Record<string, unknown> = {}
    try {
      body = res.text ? (JSON.parse(res.text) as Record<string, unknown>) : {}
    } catch {
      body = {}
    }
    // The sandbox expired: the same technician again, in a new one, and the call once more.
    if (res.status === 401 && path !== '/api/session' && !retried && cookies.civ_technician) {
      await raw('/api/session', { body: { technician: cookies.civ_technician } }, true)
      return raw(path, init, true)
    }
    if (!res.ok) {
      const message = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`
      throw new AppError(res.status, message, body)
    }
    return body
  }

  const get = <T>(path: string) => raw(path) as Promise<T>
  const post = <T>(path: string, body: unknown = {}) => raw(path, { body }) as Promise<T>

  return {
    base,
    technicianId: async () => (await jar($)).civ_technician ?? null,
    session: () => get<AppSession>('/api/session'),
    pickTechnician: (technician: string) => post<AppSession>('/api/session', { technician }),
    startOver: async () => {
      const r = (await raw('/api/session', { method: 'DELETE' })) as AppSession
      await $.store.set(JAR, {})
      return r
    },
    bundled: (provider: Provider) => get<Bundled>(`/api/bundled?provider=${provider}`),
    /** Unlocks the app's private set for the panel's sandbox (POST /api/private-set): 403 for a wrong password. */
    unlockPrivate: (password: string) => post<{ unlocked: boolean }>('/api/private-set', { password }),
    batches: () => get<{ batches: BatchSummary[] }>('/api/batches'),
    batch: (id: string) => get<BatchDetail>(`/api/batches/${id}`),
    /** A batch of the demo's synthetic documents, or (`privates`) of the private set's. */
    createBatch: (provider: Provider, name: string, documents: string[], privates: string[] = []) =>
      post<{ batch: BatchDetail['batch'] }>('/api/batches', privates.length > 0 ? { provider, name, documents, private: privates } : { provider, name, documents }),
    deleteBatch: (id: string) => raw(`/api/batches/${id}`, { method: 'DELETE' }) as Promise<{ deleted: boolean }>,
    proposal: (doc: string) => get<ProposalView>(`/api/documents/${doc}/proposal`),
    open: (doc: string, takeOver = false) => post<{ document: { lockedAt: string | null } }>(`/api/documents/${doc}/open`, { takeOver }),
    release: (doc: string, since: string) => post<{ released: boolean }>(`/api/documents/${doc}/release`, { since }),
    approve: (doc: string, approval: unknown) => post<{ next: string | null }>(`/api/documents/${doc}/approve`, approval),
    reject: (doc: string, reason: string, note: string) => post<{ next: string | null }>(`/api/documents/${doc}/reject`, { reason, note }),
    catalog: (q: string) => get<{ results: Candidate[]; names: Record<string, string> }>(`/api/catalog?q=${encodeURIComponent(q)}`),
    searchRecords: (kind: RecordKind, q: string) => get<{ results: RecordView[] }>(`/api/lis/search?kind=${kind}&q=${encodeURIComponent(q)}`),
    fusion: (doc: string, links: Partial<Record<RecordKind, string | null>>) =>
      post<{ fused: Fused; records: Record<string, RecordView>; tests: TestLine[] }>(`/api/documents/${doc}/fusion`, { links }),
    pageUrl: (doc: string, page: number) => `${base}/api/documents/${doc}/pages/${page}`,
    /** The headers a page's own request needs: the cookie and the technician. */
    headers: async () => {
      const cookies = await jar($)
      const h: Record<string, string> = {}
      const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
      if (cookie) h.cookie = cookie
      if (cookies.civ_technician) h[ACTING_HEADER] = cookies.civ_technician
      return h
    },
  }
}
