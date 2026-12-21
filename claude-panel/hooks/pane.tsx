/**
 * The panel: the screen of the work the chat drives. Its buttons do what the chat cannot:
 * approve, reject, delete a batch, start from scratch. A conflict can be settled and a code
 * removed with a click too, but it does not copy the web screen: what it adds is the chat.
 *
 * Laid out to be worked beside the chat with everything in view:
 *
 * - on top, the header (batch, document, technician) and the decision bar (how far the review
 *   is, Approve, Reject);
 * - where there is room, two columns: the page on the left, fitted to the panel's height,
 *   with the box of the item being talked about; on the right the work: what is still to
 *   resolve, with why; that item's detail with its crop magnified; the request as it stands,
 *   every field and every line as Approve would send them, each group with its record; and
 *   the change log;
 * - a narrow panel stacks them and shows the crop alone (the page on request);
 * - «Ampliar» asks for the whole window, to work by voice; the chat's last exchange (what was
 *   asked, what Claude answered) then shows on top of the work, as the chat is hidden. Escape
 *   gives the chat back.
 */
import type { Elements, EngineInterface, RenderElement, RenderSurface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { BatchDetail, Draft, Light, LogEntry, OpenDoc, Picture, RecordKind, Screen } from '../types'
import {
  approveFromPanel,
  change,
  createBatch,
  ctxOf,
  deleteBatchFromPanel,
  focusItem,
  loadBatches,
  notice,
  openDoc,
  rejectFromPanel,
  showBatch,
  showBatches,
  startOverFromPanel,
  turnPage,
  type Ctx,
} from './actions'
import {
  cap,
  checkOf,
  codesKey,
  confirm,
  explainField,
  explainLine,
  GROUPS,
  isReal,
  itemsOf,
  labelOf,
  lightOf,
  LIGHTS,
  pendingInView,
  pendingOf,
  pickBundled,
  plural,
  REJECT_REASONS,
  removeAdded,
  setCodes,
  setValue,
  STATES,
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
const talkAtom = atom({ plugin: 'verificador', key: 'talk' } as const, { asked: null, answer: null, thinking: false }, { shape: 'talk-1' })

type $ = EngineInterface
type AddedLine = Draft['added'][number]
type FieldItem = Extract<Item, { kind: 'field' }>
type LineItem = Extract<Item, { kind: 'test' }>

export const PANE = 'verificador'
const TITLE = 'Verificador'

/** Where the surface seated the pane, and how big its body is (`Pane` props). */
export type Seat = { columns?: number; rows?: number; placement?: string; surface?: string }

/** The lights in the theme's own colors, so the panel looks like the app around it. */
const COLOR = { green: 'success', orange: 'warning', red: 'error', grey: 'inactive' } as const
const CARD_BORDER = 'promptBorder'
const FOCUS_BG = '#6366f11f'
const TOUCHED_BG = '#f59e0b2e'
/** From this many columns the page and the work sit side by side. */
const TWO_COLUMNS = 90
/** From this many columns of work, the request's groups and lines go two by two. */
const GRID_COLUMNS = 84
/** The rows the header and the decision bar take above the columns. */
const TOP_ROWS = 6
/** How many log entries show; the rest is in the document's record. */
const LOG_ROWS = 6
/** How many rows «Por resolver» shows: the rest come up as these are settled. */
const PENDING_ROWS = 8

/** Why an item is still to resolve, in a few words. */
const FIELD_WHY: Record<string, string> = {
  conflict: 'el volante y los registros discrepan',
  ai_only: 'solo lo dice el volante',
  ai_only_doubtful: 'lectura dudosa',
  candidate_agrees: 'registro sin confirmar',
  candidate_only: 'solo en un registro sin confirmar',
  chosen_record: 'difiere del registro elegido',
  missing_required: 'obligatorio y vacío',
}
const LINE_WHY: Record<string, string> = {
  memory: 'de lo ya aprobado',
  memory_elsewhere: 'aprobado en otra mutua',
  search: 'por la búsqueda en el catálogo',
  model: 'elegido por el modelo',
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)))

/** A picture's box: as wide as allowed and no taller than allowed, its aspect kept (`cell`: a cell's height over its width). */
function fit(pic: Picture, maxCols: number, maxRows: number | null, cell: number): { columns: number; rows: number } {
  const perCol = pic.height / Math.max(1, pic.width) / cell
  let columns = clamp(maxCols, 1, 255)
  let rows = columns * perCol
  if (maxRows !== null && rows > maxRows) {
    rows = maxRows
    columns = clamp(maxRows / perCol, 4, 255)
  }
  return { columns, rows: clamp(rows, 1, 255) }
}

const time = (iso: string) => {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** An answer written for the chat, as plain lines: no markdown marks, a list item a bullet. */
function plainLines(md: string, max: number): string[] {
  const lines = md
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .map(l => l.replace(/^\s*#+\s*/, '').replace(/^\s*[-*]\s+/, '• ').replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trimEnd())
    .filter(l => l.trim() !== '')
  return lines.length > max ? [...lines.slice(0, max - 1), `${lines[max - 1]} …`] : lines
}

/**
 * Who made a change, as the one user at the panel reads it: «Tú · en el panel», «Claude ·
 * dictado por ti». The entry itself keeps the user's name, as the document's record does.
 */
function authorOf(l: LogEntry): string {
  return l.by === 'claude' ? 'Claude · dictado por ti' : 'Tú · en el panel'
}

export async function renderPane($: $, els: Elements[RenderSurface], seat: Seat, options: Record<string, unknown>, specs: Specs | null): Promise<RenderElement> {
  const { Box, Text, Button, Select, Input, Image, Progress } = els
  const [session, batches, batch, doc, draft, screen, logs, picture, crop, talk] = await Promise.all([
    read($, sessionAtom),
    read($, batchesAtom),
    read($, batchAtom),
    read($, docAtom),
    read($, draftAtom),
    read($, screenAtom),
    read($, logsAtom),
    read($, pictureAtom),
    read($, cropAtom),
    read($, talkAtom),
  ])
  const cols = clamp(seat.columns ?? 80, 30, 400)
  const cell = seat.surface === 'terminal' ? 2 : 2.5
  const isFull = seat.placement === 'full'
  const twoCols = cols >= TWO_COLUMNS
  const leftCols = twoCols ? Math.round(cols * (isFull ? 0.47 : 0.42)) : cols
  const workCols = twoCols ? cols - leftCols - 2 : cols
  const pageRows = seat.rows ? Math.max(12, seat.rows - TOP_ROWS) : null
  const labelCols = clamp(workCols * 0.28, 12, 24)

  /** A press: the action, its failure said in the panel. */
  const act = (fn: (ctx: Ctx) => Promise<unknown>) => async () => {
    const ctx = await ctxOf($, options)
    try {
      await update($, screenAtom, s => ({ ...s, busy: 'working' }))
      await fn(ctx)
    } catch (err) {
      await notice($, ctx, `No se pudo: ${(err as Error).message}`, 'error')
    } finally {
      await update($, screenAtom, s => ({ ...s, busy: null }))
    }
  }
  const setScreen = (patch: Partial<Screen>) => () => update($, screenAtom, s => ({ ...s, ...patch }))

  /** A card: a titled block in a light frame. */
  const card = (key: string, title: string, body: RenderElement | (RenderElement | null)[] | null, aside?: RenderElement | null, border: string = CARD_BORDER) => (
    <Box key={`card-${key}`} flexDirection="column" gap={0.5} borderStyle="round" borderColor={border} paddingX={1} paddingY={0.75}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Text size="caption" weight="semibold" dimColor>
          {title.toUpperCase()}
        </Text>
        {aside ?? null}
      </Box>
      {body}
    </Box>
  )

  // ------------------------------------------------------------ header
  const inBatch = batch && screen.batchId === batch.batch.id ? batch : null

  function DocNav({ doc, batch }: { doc: OpenDoc; batch: BatchDetail }) {
    const docs = batch.documents
    const at = docs.findIndex(d => d.id === doc.view.document.id)
    const openable = (s: string) => s !== 'queued' && s !== 'extracting' && s !== 'failed'
    const prev = at > 0 ? docs.slice(0, at).reverse().find(d => openable(d.state)) : undefined
    const next = docs.slice(at + 1).find(d => openable(d.state))
    return (
      <Box flexDirection="row" alignItems="center" gap={0.5}>
        <Text dimColor>›</Text>
        <Text weight="semibold">{doc.view.document.fileName.replace(/\.pdf$/, '')}</Text>
        <Text dimColor>{`${at + 1} de ${docs.length}`}</Text>
        {prev ? (
          <Button key="doc-prev" label="Documento anterior" onPress={act(ctx => openDoc($, ctx, prev.id))}>
            ◀
          </Button>
        ) : null}
        {next ? (
          <Button key="doc-next" label="Documento siguiente" onPress={act(ctx => openDoc($, ctx, next.id))}>
            ▶
          </Button>
        ) : null}
      </Box>
    )
  }

  /** Asks for a seat; where the surface gives none, the panel says why rather than nothing happening. */
  const askSeat = (placement: 'full' | undefined) =>
    act(async ctx => {
      const placed = await $.ui.open({ id: PANE, title: TITLE, ...(placement ? { placement } : {}) })
      if (!placed.isPlaced) await notice($, ctx, `No se pudo ampliar: ${placed.reason ?? 'esta pantalla no lo permite'}. Prueba con /verificador ampliar.`, 'error')
    })
  const seatButton = isFull ? (
    <Button key="seat-dock" plain dimColor onPress={askSeat(undefined)}>
      Reducir
    </Button>
  ) : (
    <Button key="seat-full" plain dimColor onPress={askSeat('full')}>
      Ampliar ⤢
    </Button>
  )

  const header = (
    <Box flexDirection="column" gap={0.25}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
        <Box flexDirection="row" alignItems="center" gap={0.5} flexWrap="wrap" flexShrink={1}>
          <Text weight="bold">Verificador</Text>
          <Text dimColor>·</Text>
          <Button key="nav-batches" plain dimColor={Boolean(inBatch)} onPress={act(ctx => showBatches($, ctx))}>
            Lotes
          </Button>
          {inBatch ? <Text dimColor>›</Text> : null}
          {inBatch ? (
            <Button key="nav-batch" plain dimColor={Boolean(doc)} onPress={act(ctx => showBatch($, ctx, inBatch.batch.id))}>
              {inBatch.batch.name}
            </Button>
          ) : null}
          {doc && inBatch ? <DocNav doc={doc} batch={inBatch} /> : null}
        </Box>
        <Box flexDirection="row" alignItems="center" gap={1} flexShrink={0}>
          <Text dimColor size="caption">
            {(doc ? isReal(doc.view.document) : Boolean(inBatch?.documents.some(isReal))) ? 'volante real, anonimizado' : 'datos sintéticos'}
          </Text>
          {session ? null : (
            <Button key="connect" onPress={act(async ctx => loadBatches($, ctx))}>
              Conectar
            </Button>
          )}
          {seatButton}
        </Box>
      </Box>
      {screen.notice ? (
        <Text color={screen.notice.tone === 'error' ? COLOR.red : COLOR.green} size="footnote">
          {screen.notice.text}
        </Text>
      ) : null}
    </Box>
  )

  const confirmRow = (question: string, yes: string, run: (ctx: Ctx) => Promise<unknown>) => (
    <Box flexDirection="row" gap={1} alignItems="center" justifyContent="space-between" flexWrap="wrap" borderStyle="round" borderColor={COLOR.red} padding={0.75}>
      <Text color={COLOR.red}>{question}</Text>
      <Box flexDirection="row" gap={1}>
        <Button key="confirm-no" onPress={setScreen({ confirm: null })}>
          Cancelar
        </Button>
        <Button key="confirm-yes" variant="primary" onPress={act(run)}>
          {yes}
        </Button>
      </Box>
    </Box>
  )

  function LogView({ entries }: { entries: LogEntry[] }) {
    const shown = [...entries].reverse().slice(0, LOG_ROWS)
    return card(
      'log',
      'Registro de cambios',
      shown.length === 0 ? (
        <Text dimColor size="footnote">
          Sin cambios todavía. Cada cambio queda aquí con su autor.
        </Text>
      ) : (
        shown.map(l => (
          <Box flexDirection="row" gap={1} alignItems="flex-start">
            <Text dimColor size="footnote" tabular>
              {time(l.at)}
            </Text>
            <Text size="footnote" weight="medium" color={l.by === 'claude' ? 'claude' : 'suggestion'}>
              {authorOf(l)}
            </Text>
            <Text size="footnote" maxLines={2}>
              {cap(l.what)}
            </Text>
          </Box>
        ))
      ),
      entries.length > LOG_ROWS ? <Text dimColor size="caption">{`${entries.length} en total`}</Text> : null,
    )
  }

  /** With the whole window the chat is hidden: its last exchange shows here. */
  const talkCard = isFull
    ? card(
        'talk',
        'La conversación',
        [
          talk.asked ? (
            <Text size="footnote" dimColor maxLines={2}>
              <Text weight="semibold">Tú: </Text>
              {talk.asked}
            </Text>
          ) : null,
          talk.thinking ? (
            <Text color="claude">Claude está en ello…</Text>
          ) : talk.answer ? (
            <Box flexDirection="column" gap={0.25}>
              {plainLines(talk.answer, 8).map(l => (
                <Text maxLines={3}>{l}</Text>
              ))}
            </Box>
          ) : (
            <Text dimColor size="footnote">
              Habla o escribe en el chat: aquí verás lo que te contesta Claude.
            </Text>
          ),
        ],
        <Text dimColor size="caption">
          Esc vuelve al chat
        </Text>,
        'claude',
      )
    : null

  // ------------------------------------------------------------ no document: the batches, or one batch
  if (!doc || !draft || !specs) {
    if (inBatch) {
      const docs = inBatch.documents
      const reading = docs.filter(d => d.state === 'queued' || d.state === 'extracting').length
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {talkCard}
          {reading > 0 ? <Progress label="Leyendo (lectura simulada)" value={docs.length - reading} max={docs.length} valueText={`${docs.length - reading} de ${docs.length}`} /> : null}
          {card(
            'docs',
            `Documentos · ${docs.length}`,
            docs.map(d => {
              const s = d.summary
              const counts = s ? (['red', 'orange'] as const).map(l => ({ l, n: (s.fields[l] ?? 0) + (s.tests[l] ?? 0) })).filter(c => c.n > 0) : []
              return (
                <Box key={`docrow-${d.id}`} flexDirection="row" alignItems="center" gap={1}>
                  <Button key={`doc-${d.id}`} plain onPress={act(ctx => openDoc($, ctx, d.id))}>
                    {`${d.position}. ${d.fileName.replace(/\.pdf$/, '')}`}
                  </Button>
                  <Text dimColor size="footnote">
                    {STATES[d.state] ?? d.state}
                  </Text>
                  {counts.map(c => (
                    <Text color={COLOR[c.l]} size="footnote">{`● ${c.n} ${LIGHTS[c.l]}`}</Text>
                  ))}
                </Box>
              )
            }),
          )}
          {screen.confirm === 'delete' ? (
            confirmRow(`¿Borrar el lote «${inBatch.batch.name}», sus ${docs.length} documentos y lo decidido en ellos? No se puede deshacer.`, 'Sí, borrar el lote', ctx => deleteBatchFromPanel($, ctx))
          ) : (
            <Box flexDirection="row" gap={1} justifyContent="flex-end">
              <Button key="batch-back" onPress={act(ctx => showBatches($, ctx))}>
                Volver a los lotes
              </Button>
              <Button key="batch-delete" onPress={setScreen({ confirm: 'delete' })}>
                Borrar el lote…
              </Button>
            </Box>
          )}
          <LogView entries={logs['_'] ?? []} />
        </Box>
      )
    }
    const random = (provider: 'gemini' | 'local') =>
      act(async ctx => {
        const { documents } = await ctx.app.bundled(provider)
        const picked = pickBundled(documents, { cantidad: 5, al_azar: true })
        await createBatch($, ctx, 'panel', provider, `5 al azar · ${provider === 'local' ? 'Qwen' : 'Gemini'}`, picked.map(d => d.name))
      })
    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {talkCard}
        {card(
          'batches',
          `Lotes · ${batches.length}`,
          batches.length === 0 ? (
            <Text dimColor>No hay lotes. Pide uno por chat («crea un lote con tres manuscritos en catalán que lea Qwen») o añade 5 al azar.</Text>
          ) : (
            batches.map(b => {
              const done = b.states.approved + b.states.rejected
              const parts = Object.entries(b.states)
                .filter(([, c]) => c > 0)
                .map(([s, c]) => `${c} ${STATES[s] ?? s}`)
              return (
                <Box key={`batch-${b.id}`} flexDirection="column" gap={0.25}>
                  <Box flexDirection="row" alignItems="center" gap={1} flexWrap="wrap">
                    <Button key={`open-${b.id}`} plain onPress={act(ctx => showBatch($, ctx, b.id))}>
                      {b.name}
                    </Button>
                    <Text dimColor size="footnote">{`${b.provider === 'local' ? 'Qwen' : 'Gemini'} · ${parts.join(', ')}`}</Text>
                  </Box>
                  <Progress label={`${done} de ${b.documents} decididos`} value={done} max={Math.max(1, b.documents)} />
                </Box>
              )
            })
          ),
        )}
        {screen.confirm === 'startOver' ? (
          confirmRow('¿Empezar de cero? Se borra este espacio de trabajo con todos sus lotes y decisiones.', 'Sí, empezar de cero', ctx => startOverFromPanel($, ctx))
        ) : (
          <Box flexDirection="row" gap={1} flexWrap="wrap" justifyContent="flex-end">
            <Button key="start-over" plain dimColor onPress={setScreen({ confirm: 'startOver' })}>
              Empezar de cero…
            </Button>
            <Button key="random-gemini" onPress={random('gemini')}>
              5 al azar · Gemini
            </Button>
            <Button key="random-local" onPress={random('local')}>
              5 al azar · Qwen
            </Button>
          </Box>
        )}
        <LogView entries={logs['_'] ?? []} />
      </Box>
    )
  }

  // ------------------------------------------------------------ a document
  const items = itemsOf(doc.view, specs)
  const pending = doc.readOnly ? [] : pendingOf(doc.view, specs, draft)
  const pendingKeys = new Set(pending.map(p => p.key))
  const pages = doc.view.proposal.prediction.pages.length
  const focused = items.find(i => i.key === screen.focus)
  const lineCount = items.filter(i => i.kind === 'test').length
  const fieldItems = items.filter((i): i is FieldItem => i.kind === 'field')
  const lineItems = items.filter((i): i is LineItem => i.kind === 'test')
  // How far the review is: what needed a look (red, orange, or still pending), and how much of it is settled.
  const toReview = new Set([...items.filter(i => lightOf(i) === 'red' || lightOf(i) === 'orange').map(i => i.key), ...pendingKeys]).size
  const reviewed = toReview - pending.length

  const rowBg = (key: string) => (screen.touched.includes(key) ? TOUCHED_BG : screen.focus === key ? FOCUS_BG : undefined)
  /** A label that puts its item in view; `prefix` keeps the same item's buttons apart (a row to resolve, the request). */
  const focusButton = (key: string, label: string, dim = true, prefix = 'focus') => (
    <Button key={`${prefix}-${key}`} plain dimColor={dim} onPress={act(ctx => focusItem($, ctx, key))}>
      <Text wrap="truncate-end">{label}</Text>
    </Button>
  )
  const why = (text: string | null | undefined) =>
    text ? (
      <Text dimColor size="caption">
        {text}
      </Text>
    ) : null

  // ---------------------------------------------------- rows still to resolve, with their buttons
  /** One row: the light, the label (a press puts it in view), what it holds and why, and its buttons. */
  const row = (key: string, light: Light, label: string, value: (RenderElement | null)[], buttons: RenderElement[], canFocus: boolean) => (
    <Box key={`row-${key}`} flexDirection="row" alignItems="center" gap={1} backgroundColor={rowBg(key)} paddingX={0.5}>
      <Text color={COLOR[light]}>●</Text>
      <Box width={labelCols} flexShrink={0}>
        {canFocus ? (
          focusButton(key, label, false)
        ) : (
          <Text wrap="truncate-end">
            {label}
          </Text>
        )}
      </Box>
      <Box flexDirection="row" alignItems="center" gap={1} flexGrow={1} flexShrink={1} flexWrap="wrap">
        {value}
      </Box>
      {buttons.length > 0 ? (
        <Box flexDirection="row" gap={0.5} flexShrink={0}>
          {buttons}
        </Box>
      ) : null}
    </Box>
  )

  function FieldRow({ item }: { item: FieldItem }) {
    const f = item.fused
    const value = draft!.values[item.key] ?? ''
    const changed = value.trim() !== (f.value ?? '').trim()
    const check = checkOf(item, draft!)
    const conflict = (f.reason === 'conflict' || f.reason === 'chosen_record' || f.reason === 'candidate_only') && f.ai && f.lis
    const buttons: RenderElement[] = []
    if (!doc!.readOnly && conflict && f.ai && f.lis) {
      buttons.push(
        <Button key={`ai-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => setValue(d, item.key, f.ai!.value), `${item.spec.label_es}: «${f.ai!.value}», el del volante.`))}>
          {`Volante ${f.ai.value}`}
        </Button>,
        <Button key={`lis-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => setValue(d, item.key, f.lis!.value), `${item.spec.label_es}: «${f.lis!.value}», el de los registros.`))}>
          {`Registros ${f.lis.value}`}
        </Button>,
      )
    }
    if (!doc!.readOnly && check.confirmable) {
      buttons.push(
        <Button key={`confirm-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => confirm(d, item.key), `${item.spec.label_es}: confirmado tal como se propuso, «${f.value}».`))}>
          Confirmar
        </Button>,
      )
    }
    return row(
      item.key,
      f.state,
      item.spec.label_es,
      [
        <Text weight="semibold" tabular color={COLOR[f.state === 'grey' ? 'red' : f.state]}>
          {value || '—'}
        </Text>,
        why(changed ? (check.why ?? 'cambiado') : (FIELD_WHY[f.reason] ?? check.why)),
      ],
      buttons,
      true,
    )
  }

  function LineRow({ item }: { item: LineItem }) {
    const m = item.line.mapping
    const codes = draft!.chosen[item.key] ?? []
    const check = checkOf(item, draft!)
    const nameCols = clamp(workCols - labelCols - 34, 10, 40)
    const shown: (RenderElement | null)[] =
      codes.length === 0
        ? [<Text color={COLOR.red}>sin códigos</Text>, why(m.state === 'red' ? 'ningún candidato destaca' : null)]
        : [
            ...codes.map(c =>
              doc!.readOnly ? (
                <Text>{`${c} ${short(draft!.names[c] ?? '', nameCols)}`}</Text>
              ) : (
                <Button
                  key={`code-${item.key}-${c}`}
                  label={`Quitar ${c}`}
                  plain
                  onPress={act(ctx => change($, ctx, 'panel', item.key, d => setCodes(d, item.key, (d.chosen[item.key] ?? []).filter(x => x !== c)), `${labelOf(item)}: quitado ${c}.`))}
                >
                  <Text weight="semibold">{c}</Text> <Text>{short(draft!.names[c] ?? '', nameCols)}</Text> <Text dimColor>×</Text>
                </Button>
              ),
            ),
            why(codesKey(codes) !== codesKey(m.codes) ? 'cambiado' : m.source ? LINE_WHY[m.source] : null),
          ]
    const buttons: RenderElement[] = []
    if (!doc!.readOnly && check.confirmable) {
      buttons.push(
        <Button key={`confirm-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => confirm(d, item.key), `${cap(labelOf(item))}: confirmada tal como se propuso.`))}>
          Confirmar
        </Button>,
      )
    }
    return row(item.key, m.state, `${item.index + 1}. ${item.line.text}`, shown, buttons, true)
  }

  const removeButton = (a: AddedLine, n: number) =>
    doc.readOnly ? null : (
      <Button key={`remove-${a.key}`} plain dimColor onPress={act(ctx => change($, ctx, 'panel', a.key, d => removeAdded(d, a.key), `Línea ${lineCount + n + 1} («${a.text}»): quitada.`))}>
        Quitar
      </Button>
    )

  const inView = pendingInView(pending, PENDING_ROWS)
  const pendingRows = inView.shown.map(p => {
    const item = items.find(i => i.key === p.key)
    if (item) return item.kind === 'field' ? <FieldRow item={item} /> : <LineRow item={item} />
    const n = draft.added.findIndex(a => a.key === p.key)
    const a = draft.added[n]
    if (a) return row(a.key, 'red', `${lineCount + n + 1}. ${a.text || 'prueba añadida'}`, [<Text color={COLOR.red}>sin códigos</Text>, why('añadida a mano')], [removeButton(a, n)!].filter(Boolean), false)
    return row(p.key, p.light ?? 'red', cap(p.label), [why(p.why)], [], false)
  })

  // ---------------------------------------------------- the decision bar
  const bar = doc.readOnly ? (
    <Box flexDirection="row" alignItems="center" gap={1} borderStyle="round" borderColor={CARD_BORDER} paddingX={1} paddingY={0.5}>
      <Text dimColor>{`Solo lectura: ${doc.readOnly}.`}</Text>
    </Box>
  ) : screen.rejecting ? (
    <Box flexDirection="column" gap={0.5} borderStyle="round" borderColor={COLOR.red} padding={0.75}>
      <Select
        key="reject-reason"
        label="Motivo"
        value={screen.rejectReason}
        options={REJECT_REASONS}
        onSelect={(v: string) => update($, screenAtom, s => ({ ...s, rejectReason: v }))}
      />
      <Input
        key="reject-note"
        label="Nota"
        placeholder={screen.rejectReason === 'other' ? 'Obligatoria con «Otro motivo»' : 'Opcional'}
        value={screen.rejectNote}
        onInput={(v: string) => update($, screenAtom, s => ({ ...s, rejectNote: v }))}
        onSubmit={(v: string) => update($, screenAtom, s => ({ ...s, rejectNote: v }))}
      />
      <Box flexDirection="row" gap={1} justifyContent="flex-end">
        <Button key="reject-cancel" onPress={setScreen({ rejecting: false })}>
          Cancelar
        </Button>
        <Button key="reject-do" variant="primary" onPress={act(async ctx => rejectFromPanel($, ctx, (await read($, screenAtom)).rejectReason, (await read($, screenAtom)).rejectNote))}>
          Rechazar el documento
        </Button>
      </Box>
    </Box>
  ) : (
    <Box flexDirection="row" alignItems="center" justifyContent="space-between" gap={2} flexWrap="wrap" borderStyle="round" borderColor={pending.length ? COLOR.orange : COLOR.green} paddingX={1} paddingY={0.5}>
      <Box flexDirection="row" alignItems="center" gap={2} flexGrow={1} flexShrink={1}>
        <Text color={pending.length ? COLOR.orange : COLOR.green} weight="semibold">
          {pending.length ? `${plural(pending.length, 'cosa')} por resolver` : '✓ Todo revisado: aprobar es cosa tuya'}
        </Text>
        {toReview > 0 ? (
          <Box width={clamp(cols * 0.22, 14, 36)} flexShrink={1}>
            <Progress label="Revisado" value={reviewed} max={toReview} valueText={`${reviewed} de ${toReview}`} />
          </Box>
        ) : null}
      </Box>
      <Box flexDirection="row" gap={1} alignItems="center">
        <Button key="later" plain dimColor onPress={act(ctx => showBatch($, ctx, doc.view.document.batchId))}>
          Dejar para luego
        </Button>
        <Button key="reject" onPress={setScreen({ rejecting: true })}>
          Rechazar…
        </Button>
        <Button key="approve" variant={pending.length ? 'secondary' : 'primary'} onPress={act(ctx => approveFromPanel($, ctx))}>
          Aprobar
        </Button>
      </Box>
    </Box>
  )

  // ---------------------------------------------------- the page
  const pageNav = (
    <Box flexDirection="row" gap={1} alignItems="center" justifyContent="center">
      {pages > 1 ? (
        <Button key="page-prev" label="Página anterior" onPress={act(ctx => turnPage($, ctx, screen.page - 1))}>
          ◀
        </Button>
      ) : null}
      <Text dimColor size="footnote">{`Página ${screen.page} de ${pages}`}</Text>
      {pages > 1 ? (
        <Button key="page-next" label="Página siguiente" onPress={act(ctx => turnPage($, ctx, screen.page + 1))}>
          ▶
        </Button>
      ) : null}
    </Box>
  )
  const pageView = (maxCols: number, maxRows: number | null) => (
    <Box flexDirection="column" gap={0.5} alignItems="center">
      {picture ? (
        <Box borderStyle="round" borderColor={CARD_BORDER}>
          <Image key="page" source={{ png: picture.png }} {...fit(picture, maxCols - 2, maxRows === null ? null : maxRows - 2, cell)} alt={picture.note} />
        </Box>
      ) : (
        <Text dimColor>{`Cargando la página ${screen.page}…`}</Text>
      )}
      {pageNav}
    </Box>
  )

  // ---------------------------------------------------- what is left, and the item talked about
  const toResolve = doc.readOnly
    ? null
    : card(
        'pending',
        'Por resolver',
        pending.length ? (
          [
            ...pendingRows,
            inView.hidden ? (
              <Text dimColor size="caption">
                {`Y ${inView.hidden} más: salen según resuelves. «¿Qué me queda?» las dice todas.`}
              </Text>
            ) : null,
            focused ? null : (
              <Text dimColor size="caption">
                Pulsa una fila, o pide «enséñame la fecha», para ver su recorte del volante.
              </Text>
            ),
          ]
        ) : (
          <Text color={COLOR.green}>Nada por resolver. Repasa la petición y pulsa Aprobar.</Text>
        ),
        pending.length ? <Text dimColor size="caption">{`${pending.length} de ${toReview}`}</Text> : null,
        pending.length ? CARD_BORDER : COLOR.green,
      )

  const cropShown = focused && crop && crop.key.startsWith(`crop/${doc.view.document.id}/`) ? crop : null
  const detail = focused ? (
    <Box key="detail" flexDirection="column" gap={0.5} borderStyle="round" borderColor={COLOR[lightOf(focused)]} paddingX={1} paddingY={0.75}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Text weight="semibold">
          {cap(labelOf(focused))} <Text color={COLOR[lightOf(focused)]}>{`· ${LIGHTS[lightOf(focused)]}`}</Text>
        </Text>
        <Button key="focus-off" plain dimColor label="Quitar resaltado" onPress={act(ctx => focusItem($, ctx, null))}>
          ✕
        </Button>
      </Box>
      {cropShown ? (
        <Box borderStyle="round" borderColor={CARD_BORDER} alignSelf="flex-start">
          <Image key="crop" source={{ png: cropShown.png }} {...fit(cropShown, workCols - 6, 8, cell)} alt={cropShown.note} />
        </Box>
      ) : null}
      {(focused.kind === 'field' ? explainField(focused, doc.view, draft) : explainLine(focused, doc.view, draft)).map(line => (
        <Text size="footnote">{line}</Text>
      ))}
    </Box>
  ) : null

  // ---------------------------------------------------- the request as it stands
  const grid = workCols >= GRID_COLUMNS ? 2 : 1
  const groupCols = Math.floor((workCols - 6 - (grid - 1) * 3) / grid)
  const sumLabelCols = clamp(groupCols * 0.42, 12, 22)
  const lineLabelCols = clamp(groupCols * 0.45, 12, 28)
  /** Under its group's header a label need not repeat it: «Número de solicitud», under Mutua. */
  const shortLabel = (label: string) => label.replace(/ de la mutua$/i, '')

  /** A group's record: linked, a candidate, none; chosen by hand. */
  const linkChip = (kind: RecordKind): { light: Light; text: string } => {
    const chosen = draft.links[kind]
    const link = doc.view.proposal.fused.links[kind]
    const name = (id: string | null) => (id ? (doc.view.records[id]?.title ?? id) : '')
    if (chosen === null) return { light: 'green', text: 'sin registro: es nuevo' }
    if (typeof chosen === 'string') return { light: 'green', text: `${name(chosen)}, elegido a mano` }
    if (link.status === 'linked') return { light: link.state, text: name(link.recordId) }
    if (link.status === 'candidate') return { light: link.state, text: `${name(link.recordId)}, sin confirmar` }
    if (link.status === 'ambiguous') return { light: link.state, text: `${link.candidates.length} candidatos` }
    return { light: link.state, text: 'sin registro en el LIS' }
  }

  /** A field as Approve would send it. */
  const summaryField = (item: FieldItem) => {
    const f = item.fused
    const value = (draft.values[item.key] ?? '').trim()
    const changed = value !== (f.value ?? '').trim()
    const confirmed = draft.confirmed.includes(item.key)
    const isPending = pendingKeys.has(item.key)
    const light: Light = isPending ? (f.state === 'grey' ? 'red' : f.state) : value ? 'green' : 'grey'
    return (
      <Box key={`sum-${item.key}`} flexDirection="row" alignItems="center" gap={1} backgroundColor={rowBg(item.key)} paddingX={0.5}>
        <Text color={COLOR[light]} size="caption">
          ●
        </Text>
        <Box width={sumLabelCols} flexShrink={0}>
          {focusButton(item.key, shortLabel(item.spec.label_es), true, 'see')}
        </Box>
        <Text weight={changed ? 'semibold' : 'regular'} tabular dimColor={!value} wrap="truncate-end">
          {value || '—'}
        </Text>
        {changed ? (
          <Text color="suggestion" size="caption">
            cambiado
          </Text>
        ) : confirmed ? (
          <Text color={COLOR.green} size="caption">
            ✓
          </Text>
        ) : null}
      </Box>
    )
  }

  /** A line as Approve would send it: its codes, or dropped. */
  const summaryLine = (item: LineItem) => {
    const m = item.line.mapping
    const codes = draft.chosen[item.key]
    const dropped = codes === null
    const isPending = pendingKeys.has(item.key)
    const changed = !dropped && codesKey(codes) !== codesKey(m.codes)
    const confirmed = draft.confirmed.includes(item.key)
    const light: Light = dropped ? 'grey' : isPending ? m.state : 'green'
    const nameCols = clamp(groupCols - lineLabelCols - 14, 8, 36)
    return (
      <Box key={`sum-${item.key}`} flexDirection="row" alignItems="center" gap={1} backgroundColor={rowBg(item.key)} paddingX={0.5}>
        <Text color={COLOR[light]} size="caption">
          ●
        </Text>
        <Box width={lineLabelCols} flexShrink={0}>
          {focusButton(item.key, `${item.index + 1}. ${item.line.text}`, true, 'see')}
        </Box>
        {dropped ? (
          <Text dimColor strikethrough>
            descartada
          </Text>
        ) : !codes || codes.length === 0 ? (
          <Text color={COLOR.red}>sin códigos</Text>
        ) : (
          <Text wrap="truncate-end">
            {codes.map((c, n) => (
              <Text>
                {n > 0 ? ' + ' : ''}
                <Text weight="semibold">{c}</Text> <Text dimColor>{short(draft.names[c] ?? '', codes.length > 1 ? 14 : nameCols)}</Text>
              </Text>
            ))}
          </Text>
        )}
        {changed ? (
          <Text color="suggestion" size="caption">
            cambiado
          </Text>
        ) : confirmed ? (
          <Text color={COLOR.green} size="caption">
            ✓
          </Text>
        ) : null}
      </Box>
    )
  }

  const summaryAdded = (a: AddedLine, n: number) => (
    <Box key={`sum-${a.key}`} flexDirection="row" alignItems="center" gap={1} backgroundColor={rowBg(a.key)} paddingX={0.5}>
      <Text color={COLOR[a.codes.length ? 'green' : 'red']} size="caption">
        ●
      </Text>
      <Box width={lineLabelCols} flexShrink={0}>
        <Text wrap="truncate-end">{`${lineCount + n + 1}. ${a.text || 'prueba añadida'}`}</Text>
      </Box>
      <Text wrap="truncate-end">
        {a.codes.length ? (
          a.codes.map((c, k) => (
            <Text>
              {k > 0 ? ' + ' : ''}
              <Text weight="semibold">{c}</Text> <Text dimColor>{short(draft.names[c] ?? '', 18)}</Text>
            </Text>
          ))
        ) : (
          <Text color={COLOR.red}>sin códigos</Text>
        )}
      </Text>
      <Text color="suggestion" size="caption">
        añadida a mano
      </Text>
      {removeButton(a, n)}
    </Box>
  )

  const groupBox = (key: string, title: string, kind: RecordKind | null, body: RenderElement[]) => {
    const chip = kind ? linkChip(kind) : null
    return (
      <Box key={`group-${key}`} width={grid > 1 ? groupCols : undefined} flexDirection="column" gap={0.1}>
        <Box flexDirection="row" alignItems="center" justifyContent="space-between" gap={1} backgroundColor={kind ? rowBg(`link:${kind}`) : undefined} paddingX={0.5}>
          <Text weight="semibold" size="footnote">
            {title}
          </Text>
          {chip ? (
            <Text size="caption" wrap="truncate-end">
              <Text color={COLOR[chip.light]}>●</Text> <Text dimColor={chip.light === 'green'} color={chip.light === 'green' ? undefined : COLOR[chip.light]}>{chip.text}</Text>
            </Text>
          ) : null}
        </Box>
        {body}
      </Box>
    )
  }

  const LINK_OF: Record<string, RecordKind | null> = { patient: 'patient', physician: 'physician', request: null, insurer: 'insurer' }
  const fieldGroups = GROUPS.map(g => ({ g, list: fieldItems.filter(f => f.spec.group === g.key) }))
    .filter(x => x.list.length > 0)
    .map(({ g, list }) => groupBox(g.key, g.label, LINK_OF[g.key] ?? null, list.map(summaryField)))
  const lineRows = [...lineItems.map(summaryLine), ...draft.added.map(summaryAdded)]
  const kept = lineItems.filter(l => draft.chosen[l.key] !== null).length + draft.added.length
  const half = Math.ceil(lineRows.length / grid)
  const lineColumns = grid > 1 ? [lineRows.slice(0, half), lineRows.slice(half)] : [lineRows]

  const request = card(
    'request',
    doc.readOnly ? 'La petición, como se decidió' : 'La petición, tal como queda',
    [
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} rowGap={0.75}>
        {fieldGroups}
      </Box>,
      <Box flexDirection="column" gap={0.1}>
        <Box flexDirection="row" alignItems="center" justifyContent="space-between" paddingX={0.5}>
          <Text weight="semibold" size="footnote">
            {`Pruebas · ${kept}`}
          </Text>
          <Text dimColor size="caption">
            código del laboratorio
          </Text>
        </Box>
        <Box flexDirection="row" columnGap={3} alignItems="flex-start">
          {lineColumns.map((list, n) => (
            <Box key={`lines-${n}`} width={grid > 1 ? groupCols : undefined} flexGrow={grid > 1 ? 0 : 1} flexDirection="column" gap={0.1}>
              {list}
            </Box>
          ))}
        </Box>
      </Box>,
    ],
    doc.readOnly ? null : <Text dimColor size="caption">lo que envía Aprobar</Text>,
  )

  const work = (
    <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1}>
      {talkCard}
      {toResolve}
      {detail}
      {request}
      <LogView entries={logs[doc.view.document.id] ?? []} />
    </Box>
  )

  if (twoCols) {
    return (
      <Box flexDirection="column" gap={0.75}>
        {header}
        {bar}
        <Box flexDirection="row" gap={2} alignItems="flex-start">
          <Box width={leftCols} flexShrink={0}>
            {pageView(leftCols, pageRows)}
          </Box>
          {work}
        </Box>
      </Box>
    )
  }
  return (
    <Box flexDirection="column" gap={0.75}>
      {header}
      {bar}
      <Box flexDirection="row" justifyContent="flex-end">
        <Button key="page-toggle" plain dimColor onPress={setScreen({ showPage: !screen.showPage })}>
          {screen.showPage ? 'Ocultar la página ▴' : `Ver la página ${screen.page} de ${pages} ▾`}
        </Button>
      </Box>
      {screen.showPage ? pageView(cols, pageRows) : null}
      {work}
    </Box>
  )
}
