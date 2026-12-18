/**
 * The panel: the screen of the work the chat drives. Its buttons do what the chat cannot:
 * approve, reject, delete a batch, start from scratch. A conflict can be settled and a code
 * removed with a click too, but it does not copy the web screen: what it adds is the chat.
 *
 * Laid out to be worked beside the chat with everything in view:
 *
 * - on top, the header (batch, document, technician) and the decision bar (what is left,
 *   Approve, Reject);
 * - where there is room, two columns: the page on the left, fitted to the panel's height,
 *   with the box of the item being talked about; on the right what is still to resolve, that
 *   item's detail with its crop magnified, the links, the rest folded, and the change log;
 * - a narrow panel stacks them and shows the crop alone (the page on request);
 * - «Ampliar» asks for the whole window, to work by voice; Escape gives the chat back.
 */
import type { Elements, EngineInterface, RenderElement, RenderSurface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { BatchDetail, Draft, LogEntry, OpenDoc, Picture, Screen } from '../types'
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
  switchTechnician,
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
  itemsOf,
  labelOf,
  lightOf,
  LIGHTS,
  linkText,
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

type $ = EngineInterface
type AddedLine = Draft['added'][number]

export const PANE = 'verificador'
const TITLE = 'Verificador'

/** Where the surface seated the pane, and how big its body is (`Pane` props). */
export type Seat = { columns?: number; rows?: number; placement?: string }

/** The lights in the theme's own colors, so the panel looks like the app around it. */
const COLOR = { green: 'success', orange: 'warning', red: 'error', grey: 'inactive' } as const
const FOCUS_BG = '#6366f11f'
const TOUCHED_BG = '#f59e0b2e'
/** From this many columns the page and the work sit side by side. */
const TWO_COLUMNS = 90
/** The rows the header and the decision bar take above the columns. */
const TOP_ROWS = 5
/** How many log entries show; the rest is in the document's record. */
const LOG_ROWS = 5

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)))

/** A picture's box: as wide as allowed and no taller than allowed, its aspect kept (a cell is about twice as tall as wide). */
function fit(pic: Picture, maxCols: number, maxRows: number | null): { columns: number; rows: number } {
  const perCol = pic.height / Math.max(1, pic.width) / 2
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

export async function renderPane($: $, els: Elements[RenderSurface], seat: Seat, options: Record<string, unknown>, specs: Specs | null): Promise<RenderElement> {
  const { Box, Text, Button, Select, Input, Image, Progress } = els
  const [session, batches, batch, doc, draft, screen, logs, picture, crop] = await Promise.all([
    read($, sessionAtom),
    read($, batchesAtom),
    read($, batchAtom),
    read($, docAtom),
    read($, draftAtom),
    read($, screenAtom),
    read($, logsAtom),
    read($, pictureAtom),
    read($, cropAtom),
  ])
  const cols = clamp(seat.columns ?? 80, 30, 400)
  const isFull = seat.placement === 'full'
  const twoCols = cols >= TWO_COLUMNS
  const leftCols = twoCols ? Math.round(cols * (isFull ? 0.5 : 0.44)) : cols
  const rightCols = twoCols ? cols - leftCols - 2 : cols
  const pageRows = seat.rows ? Math.max(12, seat.rows - TOP_ROWS - 2) : null
  const labelCols = clamp(rightCols * 0.3, 12, 26)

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

  /** A titled block. */
  const section = (key: string, title: string, body: RenderElement | RenderElement[] | null, aside?: RenderElement | null) => (
    <Box key={`sec-${key}`} flexDirection="column" gap={0.25}>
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
  const tech = session?.technician ?? null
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

  const seatButton = isFull ? (
    <Button key="seat-dock" plain dimColor onPress={() => $.ui.open({ id: PANE, title: TITLE })}>
      Reducir
    </Button>
  ) : (
    <Button key="seat-full" plain dimColor onPress={() => $.ui.open({ id: PANE, title: TITLE, placement: 'full' })}>
      Ampliar ⤢
    </Button>
  )

  const header = (
    <Box flexDirection="column" gap={0.25}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
        <Box flexDirection="row" alignItems="center" gap={0.5} flexWrap="wrap" flexShrink={1}>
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
            datos sintéticos
          </Text>
          {session ? (
            <Select
              key="technician"
              label="Técnico"
              value={tech?.id ?? ''}
              options={session.technicians.map(t => ({ value: t.id, label: t.name }))}
              onSelect={(v: string) => act(ctx => switchTechnician($, ctx, v))()}
            />
          ) : (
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
    return section(
      'log',
      'Registro de cambios',
      shown.length === 0 ? (
        <Text dimColor size="footnote">
          Sin cambios todavía.
        </Text>
      ) : (
        shown.map(l => (
          <Text size="footnote" maxLines={2}>
            <Text dimColor>{time(l.at)}</Text> <Text weight="medium" color={l.by === 'claude' ? 'claude' : undefined}>{l.who}</Text>
            {`: ${l.what}`}
          </Text>
        ))
      ),
      entries.length > LOG_ROWS ? <Text dimColor size="caption">{`${entries.length} en total`}</Text> : null,
    )
  }

  // ------------------------------------------------------------ no document: the batches, or one batch
  if (!doc || !draft || !specs) {
    if (inBatch) {
      const docs = inBatch.documents
      const reading = docs.filter(d => d.state === 'queued' || d.state === 'extracting').length
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {reading > 0 ? <Progress label="Leyendo (lectura simulada)" value={docs.length - reading} max={docs.length} valueText={`${docs.length - reading} de ${docs.length}`} /> : null}
          {section(
            'docs',
            `Documentos · ${docs.length}`,
            docs.map(d => {
              const s = d.summary
              const counts = s ? (['red', 'orange'] as const).map(l => ({ l, n: (s.fields[l] ?? 0) + (s.tests[l] ?? 0) })).filter(c => c.n > 0) : []
              return (
                <Box key={`docrow-${d.id}`} flexDirection="row" alignItems="center" gap={1} paddingX={0.5}>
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
        {section(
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
                <Box key={`batch-${b.id}`} flexDirection="column" gap={0.25} paddingX={0.5}>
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

  const rowBg = (key: string) => (screen.touched.includes(key) ? TOUCHED_BG : screen.focus === key ? FOCUS_BG : undefined)

  /** One row: the light, the label (a press puts it in view), what it holds, and its buttons. */
  const row = (key: string, light: keyof typeof COLOR, label: string, value: RenderElement[], buttons: RenderElement[], canFocus: boolean) => (
    <Box key={`row-${key}`} flexDirection="row" alignItems="center" gap={1} backgroundColor={rowBg(key)} paddingX={0.5}>
      <Text color={COLOR[light]}>●</Text>
      <Box width={labelCols} flexShrink={0}>
        {canFocus ? (
          <Button key={`focus-${key}`} plain dimColor onPress={act(ctx => focusItem($, ctx, key))}>
            <Text wrap="truncate-end">{label}</Text>
          </Button>
        ) : (
          <Text dimColor wrap="truncate-end">
            {label}
          </Text>
        )}
      </Box>
      <Box flexDirection="row" alignItems="center" gap={0.5} flexGrow={1} flexShrink={1} flexWrap="wrap">
        {value}
      </Box>
      {buttons.length > 0 ? (
        <Box flexDirection="row" gap={0.5} flexShrink={0}>
          {buttons}
        </Box>
      ) : null}
    </Box>
  )

  function FieldRow({ item }: { item: Extract<Item, { kind: 'field' }> }) {
    const f = item.fused
    const value = draft!.values[item.key] ?? ''
    const changed = value.trim() !== (f.value ?? '').trim()
    const check = checkOf(item, draft!)
    const confirmed = draft!.confirmed.includes(item.key)
    const isPending = pendingKeys.has(item.key)
    const conflict = (f.reason === 'conflict' || f.reason === 'chosen_record' || f.reason === 'candidate_only') && f.ai && f.lis
    const shown: RenderElement[] = [
      <Text weight={changed ? 'semibold' : 'regular'} color={isPending ? COLOR[f.state === 'grey' ? 'red' : f.state] : undefined}>
        {value || '—'}
      </Text>,
    ]
    if (changed) shown.push(<Text dimColor size="caption">cambiado</Text>)
    if (confirmed) shown.push(<Text color={COLOR.green} size="caption">✓ confirmado</Text>)
    const buttons: RenderElement[] = []
    if (!doc!.readOnly && conflict && f.ai && f.lis && isPending) {
      buttons.push(
        <Button key={`ai-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => setValue(d, item.key, f.ai!.value), `${item.spec.label_es}: «${f.ai!.value}», el del volante.`))}>
          {`Volante ${f.ai.value}`}
        </Button>,
        <Button key={`lis-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => setValue(d, item.key, f.lis!.value), `${item.spec.label_es}: «${f.lis!.value}», el de los registros.`))}>
          {`Registros ${f.lis.value}`}
        </Button>,
      )
    }
    if (!doc!.readOnly && check.confirmable && !confirmed) {
      buttons.push(
        <Button key={`confirm-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => confirm(d, item.key), `${item.spec.label_es}: confirmado tal como se propuso, «${f.value}».`))}>
          Confirmar
        </Button>,
      )
    }
    return row(item.key, f.state, item.spec.label_es, shown, buttons, true)
  }

  function LineRow({ item }: { item: Extract<Item, { kind: 'test' }> }) {
    const m = item.line.mapping
    const codes = draft!.chosen[item.key]
    const dropped = codes === null
    const changed = !dropped && codesKey(codes) !== codesKey(m.codes)
    const check = checkOf(item, draft!)
    const confirmed = draft!.confirmed.includes(item.key)
    const nameCols = clamp(rightCols - labelCols - 24, 10, 40)
    const shown: RenderElement[] = dropped
      ? [
          <Text dimColor strikethrough>
            descartada
          </Text>,
        ]
      : (codes ?? []).length === 0
        ? [<Text color={COLOR.red}>sin códigos</Text>]
        : (codes ?? []).map(c =>
            doc!.readOnly ? (
              <Text size="footnote">{`${c} ${short(draft!.names[c] ?? '', nameCols)}`}</Text>
            ) : (
              <Button
                key={`code-${item.key}-${c}`}
                label={`Quitar ${c}`}
                plain
                onPress={act(ctx => change($, ctx, 'panel', item.key, d => setCodes(d, item.key, (d.chosen[item.key] ?? []).filter(x => x !== c)), `${labelOf(item)}: quitado ${c}.`))}
              >
                <Text weight="medium">{c}</Text> <Text dimColor>{short(draft!.names[c] ?? '', nameCols)}</Text> <Text dimColor>×</Text>
              </Button>
            ),
          )
    if (changed) shown.push(<Text dimColor size="caption">cambiado</Text>)
    if (confirmed) shown.push(<Text color={COLOR.green} size="caption">✓ confirmada</Text>)
    const buttons: RenderElement[] = []
    if (!doc!.readOnly && check.confirmable && !confirmed) {
      buttons.push(
        <Button key={`confirm-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => confirm(d, item.key), `${cap(labelOf(item))}: confirmada tal como se propuso.`))}>
          Confirmar
        </Button>,
      )
    }
    return row(item.key, m.state, `${item.index + 1}. ${item.line.text}`, shown, buttons, true)
  }

  /** A line added by hand: not in the document, so nothing to put in view. */
  const addedRow = (a: AddedLine, n: number) =>
    row(
      a.key,
      a.codes.length ? 'green' : 'red',
      `${lineCount + n + 1}. ${a.text || 'prueba añadida'}`,
      [
        <Text size="footnote">{a.codes.length ? a.codes.map(c => `${c} ${short(draft.names[c] ?? '', 30)}`).join(' · ') : 'sin códigos'}</Text>,
        <Text dimColor size="caption">
          añadida a mano
        </Text>,
      ],
      doc.readOnly
        ? []
        : [
            <Button key={`remove-${a.key}`} plain dimColor onPress={act(ctx => change($, ctx, 'panel', a.key, d => removeAdded(d, a.key), `Línea ${lineCount + n + 1} («${a.text}»): quitada.`))}>
              Quitar
            </Button>,
          ],
      false,
    )

  const itemRow = (item: Item) => (item.kind === 'field' ? <FieldRow item={item} /> : <LineRow item={item} />)

  // ---------------------------------------------------- the decision bar
  const bar = doc.readOnly ? (
    <Text dimColor>{`Solo lectura: ${doc.readOnly}.`}</Text>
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
    <Box flexDirection="row" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap" borderStyle="round" borderColor={pending.length ? COLOR.orange : COLOR.green} paddingX={0.75} paddingY={0.5}>
      <Text color={pending.length ? COLOR.orange : COLOR.green} weight="semibold">
        {pending.length ? `${plural(pending.length, 'cosa')} por resolver` : 'Nada por resolver: aprobar es cosa tuya'}
      </Text>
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
      {picture ? <Image key="page" source={{ png: picture.png }} {...fit(picture, maxCols, maxRows)} alt={picture.note} /> : <Text dimColor>{`Cargando la página ${screen.page}…`}</Text>}
      {pageNav}
    </Box>
  )

  // ---------------------------------------------------- the work: what is left, the detail, the rest
  const pendingRows = pending.map(p => {
    const item = items.find(i => i.key === p.key)
    if (item) return itemRow(item)
    const n = draft.added.findIndex(a => a.key === p.key)
    if (n >= 0) return addedRow(draft.added[n]!, n)
    return row(p.key, p.light ?? 'red', cap(p.label), [<Text dimColor size="footnote">{p.why}</Text>], [], false)
  })
  const toResolve = doc.readOnly
    ? null
    : section(
        'pending',
        pending.length ? `Por resolver · ${pending.length}` : 'Por resolver',
        pending.length ? (
          pendingRows
        ) : (
          <Text color={COLOR.green} size="footnote">
            Todo revisado. Repasa lo demás si quieres y pulsa Aprobar.
          </Text>
        ),
      )

  const cropShown = focused && crop && crop.key.startsWith(`crop/${doc.view.document.id}/`) ? crop : null
  const detail = focused ? (
    <Box key="detail" flexDirection="column" gap={0.5} borderStyle="round" borderColor={COLOR[lightOf(focused)]} padding={0.75}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Text weight="semibold">
          {cap(labelOf(focused))} <Text color={COLOR[lightOf(focused)]}>{`· ${LIGHTS[lightOf(focused)]}`}</Text>
        </Text>
        <Button key="focus-off" plain dimColor label="Quitar resaltado" onPress={act(ctx => focusItem($, ctx, null))}>
          ✕
        </Button>
      </Box>
      {cropShown ? <Image key="crop" source={{ png: cropShown.png }} {...fit(cropShown, rightCols - 4, 8)} alt={cropShown.note} /> : null}
      {(focused.kind === 'field' ? explainField(focused, doc.view, draft) : explainLine(focused, doc.view, draft)).map(line => (
        <Text size="footnote">{line}</Text>
      ))}
    </Box>
  ) : (
    <Text key="detail" dimColor size="footnote">
      Pulsa un campo o una línea, o pide «enséñame la fecha»: aquí sale su detalle, con el recorte del volante.
    </Text>
  )

  const links = section(
    'links',
    'Vinculaciones',
    (['patient', 'physician', 'insurer'] as const).map(kind => (
      <Box key={`link-${kind}`} flexDirection="row" gap={1} alignItems="flex-start" backgroundColor={rowBg(`link:${kind}`)} paddingX={0.5}>
        <Text color={COLOR[draft.links[kind] === undefined ? doc.view.proposal.fused.links[kind].state : 'green']}>●</Text>
        <Text size="footnote" maxLines={2}>
          {linkText(doc.view, kind, draft.links[kind], doc.view.records)}
        </Text>
      </Box>
    )),
  )

  const restFields = items.filter((i): i is Extract<Item, { kind: 'field' }> => i.kind === 'field' && !pendingKeys.has(i.key))
  const restLines = items.filter((i): i is Extract<Item, { kind: 'test' }> => i.kind === 'test' && !pendingKeys.has(i.key))
  const restAdded = draft.added.flatMap((a, n) => (pendingKeys.has(a.key) ? [] : [addedRow(a, n)]))
  const unfolded = screen.showAll || Boolean(doc.readOnly)
  const rest = section(
    'rest',
    doc.readOnly ? 'El documento' : 'Lo demás',
    unfolded ? (
      <Box flexDirection="column" gap={0.5}>
        {GROUPS.map(g => {
          const list = restFields.filter(f => f.spec.group === g.key)
          if (list.length === 0) return null
          return (
            <Box key={`group-${g.key}`} flexDirection="column" gap={0.1}>
              <Text size="footnote" weight="medium">
                {g.label}
              </Text>
              {list.map(itemRow)}
            </Box>
          )
        })}
        {restLines.length + restAdded.length > 0 ? (
          <Box key="group-tests" flexDirection="column" gap={0.1}>
            <Text size="footnote" weight="medium">
              Pruebas
            </Text>
            {restLines.map(itemRow)}
            {restAdded}
          </Box>
        ) : null}
      </Box>
    ) : (
      <Text dimColor size="footnote">{`${plural(restFields.length, 'campo')} y ${plural(restLines.length + restAdded.length, 'prueba')}, en verde o ya resueltos. Se aprueban con el documento: repásalos antes.`}</Text>
    ),
    doc.readOnly ? null : (
      <Button key="rest-toggle" plain dimColor onPress={setScreen({ showAll: !screen.showAll })}>
        {screen.showAll ? 'Plegar ▴' : 'Ver ▾'}
      </Button>
    ),
  )

  const work = (
    <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1}>
      {toResolve}
      {detail}
      {links}
      {rest}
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
