/**
 * The panel's contract: what it keeps in the session's state, and the shapes of the app's API
 * it reads (docs/workflow.md, "API"). Only the parts the panel uses are typed; the app's own
 * types are the authority (web/src/app/_ui/api.ts).
 */

export type Light = 'green' | 'orange' | 'red' | 'grey'
export type Provider = 'gemini' | 'local'
export type RecordKind = 'patient' | 'physician' | 'insurer'
export type DocState =
  | 'queued'
  | 'extracting'
  | 'failed'
  | 'awaiting_verification'
  | 'in_verification'
  | 'approved'
  | 'rejected'

export type BBox = { x0: number; y0: number; x1: number; y1: number }

export type Technician = { id: string; name: string }

export type AppSession = {
  mode: 'replay' | 'live'
  replaySpeed: number | null
  technicians: Technician[]
  technician: Technician | null
}

export type BatchSummary = {
  id: string
  name: string
  provider: Provider
  createdBy: string
  createdAt: string
  documents: number
  states: Record<DocState, number>
}

export type DocSummary = {
  model: string
  recorded: boolean
  latencyMs: number
  pages: number
  fields: Record<Light, number>
  tests: Record<'green' | 'orange' | 'red', number>
}

export type BatchDoc = {
  id: string
  batchId: string
  position: number
  fileName: string
  /** Where its PDF comes from: the demo's synthetic set, the app's private set, or an upload. */
  origin?: 'bundled' | 'private' | 'upload'
  state: DocState
  error: string | null
  lockedBy: string | null
  lockedAt: string | null
  summary?: DocSummary | null
}

export type BatchDetail = {
  batch: { id: string; name: string; provider: Provider; createdBy: string; createdAt: string }
  documents: BatchDoc[]
}

export type BundledInfo = {
  name: string
  pages: number | null
  scanned: boolean | null
  handwritten: number | null
  language: string | null
  template: string | null
}

/** GET /api/bundled: the synthetic documents; with a private set, whether it is unlocked and, once it is, its documents. */
export type Bundled = {
  documents: BundledInfo[]
  privateSet?: { unlocked: boolean }
  private?: BundledInfo[]
}

export type FusedField = {
  name: string
  state: Light
  reason: string
  value: string | null
  source: 'lis' | 'ai' | 'default' | null
  ai: { value: string; page: number | null; bbox: BBox | null; warnings: string[] } | null
  lis: { value: string; recordId: string; confirmed: boolean } | null
}

export type RecordLink = {
  record: RecordKind
  status: 'linked' | 'candidate' | 'ambiguous' | 'none'
  state: Light
  recordId: string | null
  candidates: string[]
  matchedOn: string[]
  reason: string
  chosen?: boolean
}

export type Candidate = { kind: 'test' | 'profile'; ref: string; codes: string[]; label: string; score: number }

export type MemoryEntry = { codes: string[]; active: number; passive: number; corrections: number }

export type Mapping = {
  state: 'green' | 'orange' | 'red'
  codes: string[] | null
  source: 'memory' | 'memory_elsewhere' | 'search' | 'model' | null
  reason: string
  candidates: Candidate[]
  seen?: {
    memory: MemoryEntry[]
    elsewhere: MemoryEntry[] | null
    search: { minScore: number; minLead: number }
    model?: { answer: string[] | null } | null
  } | null
}

export type TestLine = {
  text: string
  page: number | null
  bbox: BBox | null
  box_source?: string
  mapping: Mapping
}

export type RecordView = { id: string; kind: RecordKind; title: string; detail: string }

export type Fused = { links: Record<RecordKind, RecordLink>; fields: FusedField[] }

export type Proposal = {
  prediction: {
    extractor: { model: string; input_mode: string; latency_ms?: number }
    pages: { number: number; width_pt: number; height_pt: number }[]
    fields: Record<string, { box_source?: string } | null>
  }
  fused: Fused
  tests: TestLine[]
  recorded: boolean
  trace: unknown
}

export type Decision = {
  decision: 'approved' | 'rejected'
  technician: string
  at: string
  reason: string | null
  approved: {
    fields: { name: string; value: string | null; action: string }[]
    tests: { text: string; codes: string[] | null; action: string }[]
    chosen?: Partial<Record<RecordKind, string | null>>
  } | null
}

export type ProposalView = {
  document: BatchDoc
  batch: BatchDetail['batch'] | null
  proposal: Proposal
  codes: Record<string, string>
  records: Record<string, RecordView>
  siblings: { id: string; position: number; fileName: string; state: DocState; pages: number | null }[]
  decision: Decision | null
}

export type FieldSpec = {
  name: string
  label_es: string
  group: string
  type: string
  required: boolean
  pattern?: string | null
  enum?: string[]
  lis?: { source: string; compare: string } | null
  unique?: boolean
}

/** The technician's work on the open document, kept until they approve it: the web screen's own. */
export type Draft = {
  docId: string
  /** `f:<field>`: the selected value. */
  values: Record<string, string>
  /** `t:<n>` (0-based): the line's codes, or null when dropped. */
  chosen: Record<string, string[] | null>
  /** Tests the reading missed, added by hand. */
  added: { key: string; text: string; codes: string[] }[]
  /** Red and orange items confirmed as proposed. */
  confirmed: string[]
  /** Items the technician changed. */
  touched: string[]
  /** Records chosen by hand: an id, or null for none. */
  links: Partial<Record<RecordKind, string | null>>
  /** Catalog names of the codes in view. */
  names: Record<string, string>
}

/** The document open in the panel, and whether it is this technician's to verify. */
export type OpenDoc = {
  view: ProposalView
  /** The lock's time, as the server gave it, while it is this technician's. */
  since: string | null
  /** Why it cannot be worked on, when it cannot: decided, or another technician has it. */
  readOnly: string | null
}

/** One change of the log, with its author. */
export type LogEntry = {
  at: string
  /** `panel`: made by the technician in the panel; `claude`: dictated in the chat, applied by Claude. */
  by: 'panel' | 'claude'
  who: string
  what: string
  item?: string
}

export type Picture = { key: string; png: string; width: number; height: number; note: string }

/** What the panel shows: where it is, and its open questions. */
export type Screen = {
  batchId: string | null
  docId: string | null
  page: number
  /** The item being talked about: `f:<field>`, `t:<n>`, `a:<key>`. */
  focus: string | null
  /** A narrow panel: the whole page shown (it shows the crop alone otherwise). */
  showPage: boolean
  /** A question the panel asks before it acts: delete the batch, start from scratch. */
  confirm: 'delete' | 'startOver' | null
  rejecting: boolean
  rejectReason: string
  rejectNote: string
  /** The last thing done or refused, shown under the header. */
  notice: { text: string; tone: 'ok' | 'error' } | null
  /** Items touched by the last change, highlighted. */
  touched: string[]
  busy: string | null
}

/** The chat's last exchange, for a panel that has the whole window and hides the chat. */
export type Talk = {
  /** What the technician last said or typed. */
  asked: string | null
  /** Claude's last answer, as written in the chat. */
  answer: string | null
  /** A turn is running: the answer is on its way. */
  thinking: boolean
}

declare module 'claude-code' {
  interface PluginState {
    verificador: {
      session: Shaped<AppSession | null>
      batches: Shaped<BatchSummary[]>
      batch: Shaped<BatchDetail | null>
      doc: Shaped<OpenDoc | null>
      draft: Shaped<Draft | null>
      screen: Shaped<Screen>
      logs: Shaped<Record<string, LogEntry[]>>
      picture: Shaped<Picture | null>
      crop: Shaped<Picture | null>
      open: Shaped<boolean>
      talk: Shaped<Talk>
    }
  }
}
