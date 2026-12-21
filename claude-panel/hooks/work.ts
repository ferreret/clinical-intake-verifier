/**
 * What the panel works on, as the web screen does (web/src/app/batches/[id]/[docId]/model.ts
 * and page.tsx): the items of a document, where each stands before approval, the approval
 * itself, and each item explained in words. Plain functions: no `$`, no state.
 *
 * The fields' configuration is schema/fields.json, read at the session's start: the one place
 * it lives (CLAUDE.md). The words are the web screen's Spanish ones (_ui/messages/es.ts).
 */
import type {
  BBox,
  BundledInfo,
  Draft,
  FieldSpec,
  FusedField,
  Light,
  MemoryEntry,
  ProposalView,
  RecordKind,
  RecordView,
  TestLine,
} from '../types'

// ---------------------------------------------------------------- the fields' configuration

export type Specs = { fields: FieldSpec[]; testsRequired: boolean }

export function specsFrom(json: string): Specs {
  const parsed = JSON.parse(json) as { fields: FieldSpec[]; tests?: { required?: boolean } }
  return { fields: parsed.fields, testsRequired: parsed.tests?.required !== false }
}

/** A value in its field's form: the pattern, the enum, and a date that exists. Empty is `required`'s business. */
export function inForm(spec: FieldSpec, value: string): boolean {
  if (!value) return true
  if (spec.pattern && !new RegExp(spec.pattern).test(value)) return false
  if (spec.enum && !spec.enum.includes(value)) return false
  if (spec.type === 'date') {
    const [d = 0, m = 0, y = 0] = value.split('/').map(Number)
    const date = new Date(Date.UTC(y, m - 1, d))
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return false
  }
  return true
}

export const GROUPS: { key: string; label: string }[] = [
  { key: 'patient', label: 'Paciente' },
  { key: 'physician', label: 'Médico' },
  { key: 'request', label: 'Petición' },
  { key: 'insurer', label: 'Mutua' },
]

// ---------------------------------------------------------------- items

export type Place = { page: number; bbox: BBox; exact: boolean }

export type Item =
  | { kind: 'field'; key: string; spec: FieldSpec; fused: FusedField; place: Place | null }
  | { kind: 'test'; key: string; index: number; line: TestLine; place: Place | null }

/** The page's OCR places boxes exactly, and so does Gemini; the local model's own boxes are loose. */
const exact = (source: string | undefined, inputMode: string) => source === 'ocr' || inputMode !== 'page-images'

export function itemsOf(view: ProposalView, specs: Specs): Item[] {
  const { proposal } = view
  const fused = new Map(proposal.fused.fields.map(f => [f.name, f]))
  const mode = proposal.prediction.extractor.input_mode
  const fields: Item[] = specs.fields.flatMap(spec => {
    const f = fused.get(spec.name)
    if (!f) return []
    const predicted = proposal.prediction.fields[spec.name]
    const place = f.ai?.bbox && f.ai.page ? { page: f.ai.page, bbox: f.ai.bbox, exact: exact(predicted?.box_source, mode) } : null
    return [{ kind: 'field' as const, key: `f:${spec.name}`, spec, fused: f, place }]
  })
  const tests: Item[] = proposal.tests.map((line, index) => ({
    kind: 'test' as const,
    key: `t:${index}`,
    index,
    line,
    place: line.bbox && line.page ? { page: line.page, bbox: line.bbox, exact: exact(line.box_source, mode) } : null,
  }))
  return [...fields, ...tests]
}

export const lightOf = (item: Item): Light => (item.kind === 'field' ? item.fused.state : item.line.mapping.state)

export const codesKey = (codes: string[] | null | undefined) => (codes ? [...codes].sort().join(',') : '')

/** The work a document starts with: what was proposed, or, once decided, what was approved. */
export function freshDraft(view: ProposalView, specs: Specs): Draft {
  const items = itemsOf(view, specs)
  const record = view.decision?.approved ?? null
  const approved = new Map(record?.fields.map(f => [f.name, f.value]) ?? [])
  const values: Record<string, string> = {}
  const chosen: Record<string, string[] | null> = {}
  for (const i of items) {
    if (i.kind === 'field') values[i.key] = (record ? approved.get(i.spec.name) : i.fused.value) ?? ''
    else chosen[i.key] = record ? (record.tests[i.index]?.codes ?? null) : (i.line.mapping.codes ?? [])
  }
  const added = (record?.tests ?? [])
    .filter(l => l.action === 'added')
    .map((l, n) => ({ key: `a:${n}`, text: l.text, codes: l.codes ?? [] }))
  const confirmed = [
    ...(record?.fields.filter(f => f.action === 'confirmed').map(f => `f:${f.name}`) ?? []),
    ...(record?.tests.flatMap((l, n) => (l.action === 'confirmed' ? [`t:${n}`] : [])) ?? []),
  ]
  return {
    docId: view.document.id,
    values,
    chosen,
    added,
    confirmed,
    touched: [],
    links: record?.chosen ?? {},
    names: { ...view.codes },
  }
}

// ---------------------------------------------------------------- where each item stands

export type Check = { pending: boolean; confirmable: boolean; why: string | null }

const needsCheck = (state: Light) => state === 'red' || state === 'orange'

/**
 * Where an item stands before approval, as the server checks it again (decide.ts): a red or
 * orange one is resolved by changing it or confirming it as proposed; a green one is covered
 * by the approval itself. A required field must have a value; a kept line, codes.
 */
export function checkOf(item: Item, draft: Draft): Check {
  const confirmed = draft.confirmed.includes(item.key)
  if (item.kind === 'field') {
    const v = (draft.values[item.key] ?? '').trim()
    const valid = inForm(item.spec, v)
    const asProposed = needsCheck(item.fused.state) && v === (item.fused.value ?? '').trim()
    const confirmable = valid && asProposed && v !== ''
    const why =
      !v && item.fused.reason === 'conflict'
        ? 'el volante y los registros discrepan: elige uno, o dicta el valor'
        : item.spec.required && !v
        ? 'es obligatorio y está vacío'
        : !valid
          ? `«${v}» no tiene la forma del campo`
          : asProposed && v === ''
            ? 'no tiene valor: elige el del volante o el de los registros, o dicta uno'
            : confirmable && !confirmed
              ? `está en ${LIGHTS[item.fused.state]}: cámbialo o confírmalo`
              : null
    return { pending: why !== null, confirmable, why }
  }
  const codes = draft.chosen[item.key]
  if (codes === null) return { pending: false, confirmable: false, why: null }
  const m = item.line.mapping
  const confirmable = needsCheck(m.state) && m.codes !== null && codesKey(codes ?? []) === codesKey(m.codes)
  const why =
    !codes || codes.length === 0
      ? 'no tiene códigos'
      : confirmable && !confirmed
        ? `está en ${LIGHTS[m.state]}: cambia sus códigos o confírmalos`
        : null
  return { pending: why !== null, confirmable, why }
}

export type Pending = { key: string; label: string; why: string; light: Light | null }

/** Everything still in the way of approving, in the screen's order. */
export function pendingOf(view: ProposalView, specs: Specs, draft: Draft): Pending[] {
  const items = itemsOf(view, specs)
  const out: Pending[] = []
  for (const i of items) {
    const c = checkOf(i, draft)
    if (c.pending && c.why) out.push({ key: i.key, label: labelOf(i), why: c.why, light: lightOf(i) })
  }
  draft.added.forEach((a, n) => {
    if (a.codes.length === 0) out.push({ key: a.key, label: `prueba añadida ${items.filter(i => i.kind === 'test').length + n + 1}`, why: 'no tiene códigos', light: null })
  })
  const kept = items.some(i => i.kind === 'test' && draft.chosen[i.key] !== null)
  if (specs.testsRequired && draft.added.length === 0 && !kept) {
    out.push({ key: 'tests', label: 'pruebas', why: 'una petición necesita al menos una prueba: conserva o añade una', light: null })
  }
  return out
}

/**
 * The rows «Por resolver» shows: what needs a decision (red) first, then the rest, at most
 * `max`, so that a long list does not push the item talked about and the request out of view.
 * The others come up as these are settled.
 */
export function pendingInView(pending: Pending[], max: number): { shown: Pending[]; hidden: number } {
  const red = (p: Pending) => (p.light ?? 'red') === 'red'
  const shown = [...pending.filter(red), ...pending.filter(p => !red(p))].slice(0, max)
  return { shown, hidden: pending.length - shown.length }
}

/** What approving sends: exactly what the web screen sends (decide.ts, ApprovalInput). */
export function approvalOf(view: ProposalView, specs: Specs, draft: Draft) {
  const items = itemsOf(view, specs)
  return {
    fields: Object.fromEntries(
      items.flatMap(i => (i.kind === 'field' ? [[i.spec.name, (draft.values[i.key] ?? '').trim() || null]] : [])),
    ),
    lines: items.flatMap(i => (i.kind === 'test' ? [draft.chosen[i.key] === undefined ? [] : draft.chosen[i.key]] : [])),
    added: draft.added.map(a => ({ text: a.text, codes: a.codes })),
    confirmed: [...draft.confirmed],
    links: draft.links,
  }
}

// ---------------------------------------------------------------- changing the draft

/** An edit undoes a confirmation: going back to the proposed value must be confirmed again. */
function touch(draft: Draft, key: string): Draft {
  return {
    ...draft,
    touched: draft.touched.includes(key) ? draft.touched : [...draft.touched, key],
    confirmed: draft.confirmed.filter(k => k !== key),
  }
}

export function setValue(draft: Draft, key: string, value: string): Draft {
  return { ...touch(draft, key), values: { ...draft.values, [key]: value } }
}

export function setCodes(draft: Draft, key: string, codes: string[] | null): Draft {
  if (key.startsWith('a:')) {
    return { ...touch(draft, key), added: draft.added.map(a => (a.key === key ? { ...a, codes: codes ?? [] } : a)) }
  }
  return { ...touch(draft, key), chosen: { ...draft.chosen, [key]: codes } }
}

export function confirm(draft: Draft, key: string): Draft {
  return draft.confirmed.includes(key) ? draft : { ...draft, confirmed: [...draft.confirmed, key] }
}

/** Back to the proposal: the proposed value or codes, unconfirmed, untouched. */
export function restore(draft: Draft, item: Item): Draft {
  const rest = { ...draft, touched: draft.touched.filter(k => k !== item.key), confirmed: draft.confirmed.filter(k => k !== item.key) }
  if (item.kind === 'field') return { ...rest, values: { ...draft.values, [item.key]: item.fused.value ?? '' } }
  return { ...rest, chosen: { ...draft.chosen, [item.key]: item.line.mapping.codes ?? [] } }
}

/** The key of a line added by hand: made once, so a retried write adds the same line. */
export const addedKey = (draft: Draft) => `a:${Date.now().toString(36)}${draft.added.length}`

export function addLine(draft: Draft, text: string, codes: string[], key = addedKey(draft)): Draft {
  if (draft.added.some(a => a.key === key)) return draft
  return { ...draft, added: [...draft.added, { key, text, codes }], touched: [...draft.touched, key] }
}

export function removeAdded(draft: Draft, key: string): Draft {
  return { ...draft, added: draft.added.filter(a => a.key !== key), touched: draft.touched.filter(k => k !== key) }
}

/**
 * The work once the document is fused again with other links (page.tsx, relink): a field the
 * technician has not changed takes the new proposal; a record chosen from the search prevails
 * over an edit where it has a value; field confirmations start over. With another insurer the
 * lines come mapped again: those not touched take the new codes, their confirmations too.
 */
export function relinked(
  draft: Draft,
  before: ProposalView,
  after: { fields: FusedField[]; tests: TestLine[] },
  id: string | null | undefined,
): Draft {
  const was = new Map(before.proposal.fused.fields.map(f => [f.name, (f.value ?? '').trim()]))
  const prevailed = new Set(
    after.fields.filter(f => typeof id === 'string' && f.source === 'lis' && f.lis?.recordId === id).map(f => `f:${f.name}`),
  )
  const values = Object.fromEntries(
    Object.entries(draft.values).map(([key, v]) => {
      const f = after.fields.find(x => `f:${x.name}` === key)
      return [key, f && (prevailed.has(key) || v.trim() === was.get(f.name)) ? (f.value ?? '') : v]
    }),
  )
  const remapped = JSON.stringify(after.tests) !== JSON.stringify(before.proposal.tests)
  const touched = draft.touched.filter(k => !prevailed.has(k))
  const chosen = remapped
    ? Object.fromEntries(
        Object.entries(draft.chosen).map(([key, codes]) => {
          const line = after.tests[Number(key.slice(2))]
          return [key, line && !draft.touched.includes(key) ? (line.mapping.codes ?? []) : codes]
        }),
      )
    : draft.chosen
  const confirmed = draft.confirmed.filter(k => !k.startsWith('f:') && !(remapped && k.startsWith('t:') && !draft.touched.includes(k)))
  return { ...draft, values, chosen, touched, confirmed }
}

// ---------------------------------------------------------------- naming things by voice

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Words a field is called by when spoken, beside its name and label. */
const SPOKEN: Record<string, string[]> = {
  Paciente: ['nombre', 'paciente', 'nombre del paciente'],
  FechaNacimiento: ['fecha', 'nacimiento', 'fecha de nacimiento'],
  Edad: ['edad', 'años'],
  Sexo: ['sexo', 'genero'],
  DocumentoIdentidad: ['dni', 'nie', 'documento', 'documento de identidad', 'identidad'],
  Telefono: ['telefono', 'movil'],
  NombreMedico: ['medico', 'doctor', 'doctora', 'medico solicitante', 'facultativo'],
  NumeroColegiado: ['colegiado', 'numero de colegiado'],
  NumeroPeticion: ['peticion', 'numero de peticion'],
  NombreMutua: ['mutua', 'aseguradora', 'compania'],
  NumeroSolicitudMutua: ['solicitud', 'numero de solicitud'],
  NumeroAutorizacion: ['autorizacion', 'numero de autorizacion'],
  NumeroTarjeta: ['tarjeta', 'numero de tarjeta'],
}

export function findField(specs: Specs, said: string): FieldSpec | null {
  const q = fold(said)
  if (!q) return null
  const exactName = specs.fields.find(s => fold(s.name) === q || fold(s.name) === q.replace(/ /g, ''))
  if (exactName) return exactName
  const byLabel = specs.fields.find(s => fold(s.label_es) === q || (SPOKEN[s.name] ?? []).includes(q))
  if (byLabel) return byLabel
  const partial = specs.fields.filter(s => [s.label_es, ...(SPOKEN[s.name] ?? [])].some(w => fold(w).includes(q) || q.includes(fold(w))))
  return partial.length === 1 ? (partial[0] ?? null) : null
}

export function fieldNames(specs: Specs): string {
  return specs.fields.map(s => `${s.name} (${s.label_es})`).join(', ')
}

// ---------------------------------------------------------------- the one real document

/**
 * The one real document the panel may open (docs/claude-panel.md, "Data"): a real volante,
 * anonymized by the company and sent by it to be shown. The app serves it as a private set of
 * that document alone; its folder, outside git, holds the password the app was started with,
 * which the panel reads from there and never from the chat.
 */
export const REAL = { file: 'volante-real.pdf', password: 'samples_real/volante-real/password' } as const

/** The real volante among a private set's documents, only when it is the one and only: null for any other set. */
export function realOf(offered: BundledInfo[] | undefined): BundledInfo | null {
  return offered?.length === 1 && offered[0]!.name === REAL.file ? offered[0]! : null
}

/** The real volante: the one real document the panel shows. */
export function isReal(doc: { origin?: string; fileName: string }): boolean {
  return doc.origin === 'private' && doc.fileName === REAL.file
}

/** A batch's document the panel may open: a synthetic one, or the real volante; no other real one, from a private set or uploaded. */
export function mayOpen(doc: { origin?: string; fileName: string }): boolean {
  return doc.origin === 'bundled' || isReal(doc)
}

export const NOT_THE_REAL_ONE = 'es un documento real que no es el volante real: el panel no lo abre'

/** The bundled documents a description in words picks, in order or at random. */
export function pickBundled(
  docs: BundledInfo[],
  want: { cantidad: number; manuscritos?: boolean; idioma?: string; escaneados?: boolean; paginas_max?: number; plantilla?: string; al_azar?: boolean; nombres?: string[] },
  random: () => number = Math.random,
): BundledInfo[] {
  if (want.nombres && want.nombres.length > 0) {
    const wanted = want.nombres.map(n => (n.endsWith('.pdf') ? n : `${n}.pdf`))
    return docs.filter(d => wanted.includes(d.name))
  }
  let pool = docs.filter(
    d =>
      (want.manuscritos === undefined || ((d.handwritten ?? 0) > 0) === want.manuscritos) &&
      (want.idioma === undefined || d.language === want.idioma) &&
      (want.escaneados === undefined || d.scanned === want.escaneados) &&
      (want.paginas_max === undefined || (d.pages ?? 99) <= want.paginas_max) &&
      (want.plantilla === undefined || d.template === want.plantilla),
  )
  if (want.al_azar) {
    pool = [...pool]
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[pool[i], pool[j]] = [pool[j]!, pool[i]!]
    }
  }
  return pool.slice(0, Math.max(1, Math.min(50, want.cantidad)))
}

// ---------------------------------------------------------------- words

export const LIGHTS: Record<Light, string> = { green: 'verde', orange: 'naranja', red: 'rojo', grey: 'gris' }

export const STATES: Record<string, string> = {
  queued: 'en cola',
  extracting: 'leyéndose',
  failed: 'fallido',
  awaiting_verification: 'por verificar',
  in_verification: 'en verificación',
  approved: 'aprobado',
  rejected: 'rechazado',
}

export const REASONS: Record<string, string> = {
  agree: 'El documento y los registros del laboratorio coinciden',
  lis_only: 'No está en el documento; tomado de los registros del laboratorio',
  ai_only: 'Solo lo dice el documento',
  ai_only_doubtful: 'Solo en el documento, y la lectura parece dudosa',
  conflict: 'El documento y los registros discrepan; decide el técnico',
  candidate_agrees: 'Coincide con un registro aún no confirmado como de este paciente',
  chosen_record: 'Del registro que elegiste, que difiere del documento',
  candidate_only: 'Solo en un registro aún no confirmado como de este paciente',
  default: 'El valor por defecto del sistema',
  missing_required: 'Falta, y es obligatorio',
  absent_optional: 'Ausente, y opcional',
}

export const SOURCES: Record<string, string> = { lis: 'de los registros', ai: 'del documento', default: 'por defecto' }

export const MAPPING_SOURCES: Record<string, string> = {
  memory: 'aprobada antes para esta mutua',
  memory_elsewhere: 'aprobada antes para otras mutuas',
  search: 'la mejor coincidencia del catálogo',
  model: 'elegida por el modelo entre los candidatos del catálogo',
}

export const LINKS: Record<string, string> = { linked: 'enlazado', candidate: 'candidato', ambiguous: 'ambiguo', none: 'sin registro' }

export const KINDS: Record<RecordKind, string> = { patient: 'paciente', physician: 'médico', insurer: 'mutua' }

export const REJECT_REASONS: { value: string; label: string }[] = [
  { value: 'illegible', label: 'Ilegible' },
  { value: 'not_a_request', label: 'No es una petición de laboratorio' },
  { value: 'duplicate', label: 'Duplicado' },
  { value: 'other', label: 'Otro motivo' },
]

/** The server's explanations, written in English, in the web screen's Spanish (es.ts, SERVER). */
const SERVER: [RegExp, (...m: string[]) => string][] = [
  [/^identity document and name or birth date agree$/, () => 'coinciden el documento de identidad y el nombre o la fecha de nacimiento'],
  [/^the identity document matches a record whose name and birth date do not$/, () => 'el documento de identidad coincide con un registro cuyo nombre y fecha de nacimiento no coinciden'],
  [/^there is no identity document on the form$/, () => 'el volante no trae documento de identidad'],
  [/^the identity document matches no record$/, () => 'el documento de identidad no coincide con ningún registro'],
  [/^name and birth date match one record$/, () => 'el nombre y la fecha de nacimiento coinciden con un registro'],
  [/^name and birth date match (\d+) records$/, n => `el nombre y la fecha de nacimiento coinciden con ${n} registros`],
  [/^the name matches (\d+) record\(s\) but no birth date does$/, n => `el nombre coincide con ${n} registro(s), pero ninguna fecha de nacimiento`],
  [/^the birth date matches and the name is close to (\d+) record\(s\)$/, n => `la fecha de nacimiento coincide y el nombre se parece a ${n} registro(s)`],
  [/^no record matches: a patient the lab has not seen$/, () => 'ningún registro coincide: un paciente nuevo para el laboratorio'],
  [/^registration number and name agree$/, () => 'coinciden el número de colegiado y el nombre'],
  [/^the registration number matches a record with another name$/, () => 'el número de colegiado coincide con un registro de otro nombre'],
  [/^the name matches one record$/, () => 'el nombre coincide con un registro'],
  [/^the name matches (\d+) records$/, n => `el nombre coincide con ${n} registros`],
  [/^no record matches: a physician the lab does not know$/, () => 'ningún registro coincide: un médico que el laboratorio no conoce'],
  [/^the name matches a registered insurer$/, () => 'el nombre coincide con una mutua registrada'],
  [/^the name matches (\d+) insurers$/, n => `el nombre coincide con ${n} mutuas`],
  [/^the document names no insurer$/, () => 'el volante no nombra ninguna mutua'],
  [/^the insurer is not registered in the LIS$/, () => 'la mutua no está registrada en el LIS'],
  [/^chosen by the technician$/, () => 'elegido por el técnico'],
  [/^the technician says there is no record: a new one$/, () => 'el técnico indica que no hay registro: es nuevo'],
  [/^(.+) · born (.+)$/, (doc, date) => `${doc} · nacido/a el ${date}`],
  [/^No\. (.+)$/, n => `N.º ${n}`],
  [/^approved with (\d+) different meanings for this insurer$/, n => `aprobada con ${n} significados distintos para esta mutua`],
  [/^approved (\d+) times? for this insurer$/, n => `aprobada ${n} ${n === '1' ? 'vez' : 'veces'} para esta mutua`],
  [/^approved (\d+) time\(s\) for this insurer$/, n => `aprobada ${n} ${n === '1' ? 'vez' : 'veces'} para esta mutua`],
  [/^corrected (\d+) times$/, n => `corregida ${n} ${n === '1' ? 'vez' : 'veces'}`],
  [/^approved (\d+) time\(s\) for other insurers$/, n => `aprobada ${n} ${n === '1' ? 'vez' : 'veces'} para otras mutuas`],
  [/^closest catalog entry: (.+)$/, label => `la entrada más parecida del catálogo: ${label}`],
  [/^no catalog entry stands out$/, () => 'ninguna entrada del catálogo destaca'],
  [/^nothing in the catalog looks like it$/, () => 'nada del catálogo se le parece'],
  [/^chosen by the model among the catalog candidates$/, () => 'elegida por el modelo entre los candidatos del catálogo'],
  [/^the model found no candidate that fits$/, () => 'el modelo no encontró ningún candidato que encaje'],
  [/^no recorded reply for this request$/, () => 'no hay respuesta grabada para esta consulta'],
  [/^no mapping model is configured$/, () => 'no hay ningún modelo de mapeo configurado'],
]

export function server(text: string): string {
  const one = (part: string) => {
    for (const [re, to] of SERVER) {
      const m = re.exec(part.trim())
      if (m) return to(...m.slice(1))
    }
    return null
  }
  const whole = one(text)
  if (whole) return whole
  for (const sep of ['; ', ', ']) {
    const parts = text.split(sep).map(one)
    if (parts.length > 1 && parts.every(p => p !== null)) return parts.join(sep)
  }
  return text
}

export function labelOf(item: Item): string {
  return item.kind === 'field' ? item.spec.label_es : `línea ${item.index + 1} («${item.line.text}»)`
}

export const codesText = (codes: string[], names: Record<string, string>) =>
  codes.map(c => (names[c] ? `${c} (${names[c]})` : c)).join(' + ')

const fmt = (n: number) => n.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Why a field is what it is: read, records, proposed and from where, and what the technician did. */
export function explainField(item: Extract<Item, { kind: 'field' }>, view: ProposalView, draft: Draft): string[] {
  const { fused: f, spec } = item
  const out: string[] = []
  out.push(f.ai ? `Leído: «${f.ai.value}»${f.ai.page ? `, en la página ${f.ai.page}` : ''}.` : 'No se leyó en el documento.')
  if (f.ai && f.ai.warnings.length > 0) out.push(`Con un aviso de la lectura: ${f.ai.warnings.join(', ')}.`)
  if (!spec.lis) out.push('Los registros del laboratorio no guardan este campo.')
  else if (!f.lis) out.push('No hay registro enlazado que lo confirme.')
  else {
    const who = view.records[f.lis.recordId]?.title ?? f.lis.recordId
    out.push(`Registros: ${who} guarda «${f.lis.value}»${f.lis.confirmed ? '' : ', un registro aún no confirmado como el de este documento'}.`)
  }
  out.push(`${REASONS[f.reason] ?? f.reason}.`)
  out.push(f.value !== null && f.source ? `Propuesto: «${f.value}», ${SOURCES[f.source]}.` : 'Propuesto: nada, decide el técnico.')
  const selected = (draft.values[item.key] ?? '').trim()
  if (selected !== (f.value ?? '').trim()) out.push(selected ? `Seleccionado ahora: «${selected}», cambiado.` : 'Seleccionado ahora: vacío.')
  else if (draft.confirmed.includes(item.key)) out.push('Confirmado tal como se propuso.')
  else if (f.state === 'green') out.push('Verde: lo cubre la aprobación de toda la petición.')
  else if (f.state !== 'grey') out.push('Pendiente de cambiar o confirmar.')
  return out
}

function memoryVerdict(memory: MemoryEntry[]): string {
  const trusted = memory.filter(e => e.active > 0)
  if (trusted.length > 1) return `Aprobada con ${trusted.length} significados distintos: rojo, elige el técnico.`
  const e = trusted[0]
  if (trusted.length === 1 && e) {
    return e.active >= 2 && e.corrections === 0
      ? `Aprobada ${e.active} veces, de forma activa y sin contradicciones: verde.`
      : 'Aprobada, pero no las veces suficientes o con contradicciones: naranja.'
  }
  return memory.length > 0 ? 'Solo aprobada tal como se mostraba en verde: no se usa.' : 'Nunca aprobada para esta mutua.'
}

/** Why a line's codes were proposed: the memory, the catalog search, the model. */
export function explainLine(item: Extract<Item, { kind: 'test' }>, view: ProposalView, draft: Draft): string[] {
  const m = item.line.mapping
  const seen = m.seen
  const names = draft.names
  const out: string[] = [`Leído: «${item.line.text}»${item.line.page ? `, página ${item.line.page}` : ''}.`]
  if (!seen) out.push('Procesado antes del registro de decisiones: no se sabe qué tenía la memoria.')
  else {
    for (const e of seen.memory) {
      out.push(`Memoria: ${codesText(e.codes, names)}, aprobada ${e.active} ${e.active === 1 ? 'vez' : 'veces'} por un técnico que actuó y ${e.passive} tal como se mostraba${e.corrections ? `, sustituida ${e.corrections}` : ''}.`)
    }
    out.push(memoryVerdict(seen.memory))
    if (seen.elsewhere !== null) {
      const other = seen.elsewhere.filter(e => e.active > 0).sort((a, b) => b.active - a.active)[0]
      out.push(other ? `Aprobada ${other.active} ${other.active === 1 ? 'vez' : 'veces'} para otras mutuas como ${codesText(other.codes, names)}: una sugerencia, naranja.` : 'Tampoco aprobada para otras mutuas.')
    }
  }
  const settled = m.source === 'memory' || m.source === 'memory_elsewhere' || (seen && seen.memory.filter(e => e.active > 0).length > 1)
  if (settled) out.push('El catálogo no hizo falta: lo resolvió la memoria.')
  else {
    const [first, second] = m.candidates
    if (!first) out.push('Nada del catálogo se le parece: rojo.')
    else {
      out.push(`Catálogo, lo más parecido: ${m.candidates.slice(0, 3).map(c => `${c.label} (${fmt(c.score)})`).join(', ')}.`)
      if (seen) {
        const lead = first.score - (second?.score ?? 0)
        const stands = first.score >= seen.search.minScore && lead >= seen.search.minLead
        out.push(`La mejor puntúa ${fmt(first.score)} y aventaja en ${fmt(lead)}; se propone si llega a ${fmt(seen.search.minScore)} y aventaja en ${fmt(seen.search.minLead)}: ${stands ? 'destaca, naranja' : 'ninguna destaca, rojo'}.`)
      }
    }
    if (seen?.model) {
      out.push(seen.model.answer ? `El modelo eligió ${codesText(seen.model.answer, names)} entre los candidatos, con todo el volante como contexto: naranja.` : 'El modelo no encontró ningún candidato que encaje: sigue en rojo.')
    } else if (seen) out.push('El modelo no se consultó: solo van a él las líneas que quedan en rojo.')
  }
  const from = m.source ? MAPPING_SOURCES[m.source] : server(m.reason)
  out.push(m.codes ? `Propuesto en ${LIGHTS[m.state]}: ${codesText(m.codes, names)}, ${from}.` : `${LIGHTS[m.state]}: sin códigos propuestos (${from}).`)
  const codes = draft.chosen[item.key]
  if (codes === null) out.push('Descartada: no es una prueba, o no se pidió.')
  else if (codes && codesKey(codes) !== codesKey(m.codes)) out.push(`Seleccionado ahora: ${codes.length ? codesText(codes, names) : 'ningún código'}.`)
  else if (draft.confirmed.includes(item.key)) out.push('Confirmada tal como se propuso.')
  else if (m.state === 'green') out.push('Verde: la cubre la aprobación de toda la petición.')
  else out.push('Pendiente de cambiar o confirmar.')
  return out
}

/** A link to a record in words: its status, the record or the candidates, and why. */
export function linkText(view: ProposalView, kind: RecordKind, chosen: string | null | undefined, records: Record<string, RecordView>): string {
  const link = view.proposal.fused.links[kind]
  const name = (id: string) => (records[id] ? `${records[id].title} (${server(records[id].detail)})` : id)
  if (chosen === null) return `${cap(KINDS[kind])}: sin registro, lo indicaste tú (es nuevo).`
  if (typeof chosen === 'string') return `${cap(KINDS[kind])}: ${name(chosen)}, elegido por ti.`
  const why = server(link.reason)
  if (link.status === 'linked' && link.recordId) return `${cap(KINDS[kind])}: enlazado con ${name(link.recordId)}, porque ${why}.`
  if (link.status === 'candidate' && link.recordId) return `${cap(KINDS[kind])}: un candidato, ${name(link.recordId)}, sin confirmar, porque ${why}.`
  if (link.status === 'ambiguous') return `${cap(KINDS[kind])}: ambiguo, ${link.candidates.length} candidatos (${link.candidates.map(name).join('; ')}), porque ${why}.`
  return `${cap(KINDS[kind])}: sin registro, porque ${why}.`
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}
