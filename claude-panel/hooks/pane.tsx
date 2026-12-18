/**
 * The panel: the screen of the work the chat drives. It shows the document, the proposal,
 * the item being talked about and the change log with each change's author. Its buttons do
 * what the chat cannot: approve, reject, delete a batch, start from scratch. A conflict can be
 * settled and a code removed with a click too, but it does not copy the web screen: what it
 * adds is the chat.
 */
import type { Elements, EngineInterface, RenderElement, RenderSurface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import type { BatchDetail, LogEntry, OpenDoc, Picture, Screen } from '../types'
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

export const PANE = 'verificador'

const COLOR = { green: '#059669', orange: '#d97706', red: '#dc2626', grey: '#94a3b8' } as const
const FOCUS_BG = '#6366f122'
const TOUCHED_BG = '#f59e0b2e'

const time = (iso: string) => {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export async function renderPane($: $, els: Elements[RenderSurface], bodyColumns: number | undefined, options: Record<string, unknown>, specs: Specs | null): Promise<RenderElement> {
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
  const cols = Math.max(30, Math.min(255, bodyColumns ?? 70))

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

  // ------------------------------------------------------------ header
  const tech = session?.technician ?? null
  const header = (
    <Box flexDirection="column" gap={0.5}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Text weight="semibold">Verificador · datos sintéticos</Text>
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
      </Box>
      <Box flexDirection="row" alignItems="center" gap={1} flexWrap="wrap">
        <Button key="nav-batches" plain dimColor onPress={act(ctx => showBatches($, ctx))}>
          Lotes
        </Button>
        {batch && (
          <Button key="nav-batch" plain dimColor={Boolean(doc)} onPress={act(ctx => showBatch($, ctx, batch.batch.id))}>
            {`› «${batch.batch.name}»`}
          </Button>
        )}
        {doc && batch && <DocNav doc={doc} batch={batch} />}
      </Box>
      {screen.notice && (
        <Text color={screen.notice.tone === 'error' ? COLOR.red : COLOR.green} size="footnote">
          {screen.notice.text}
        </Text>
      )}
    </Box>
  )

  function DocNav({ doc, batch }: { doc: OpenDoc; batch: BatchDetail }) {
    const docs = batch.documents
    const at = docs.findIndex(d => d.id === doc.view.document.id)
    const openable = (s: string) => s !== 'queued' && s !== 'extracting' && s !== 'failed'
    const prev = at > 0 ? docs.slice(0, at).reverse().find(d => openable(d.state)) : undefined
    const next = docs.slice(at + 1).find(d => openable(d.state))
    return (
      <Box flexDirection="row" alignItems="center" gap={1}>
        <Text>{`› ${at + 1} de ${docs.length} · ${doc.view.document.fileName.replace(/\.pdf$/, '')}`}</Text>
        {prev && (
          <Button key="doc-prev" onPress={act(ctx => openDoc($, ctx, prev.id))}>
            ◀ Anterior
          </Button>
        )}
        {next && (
          <Button key="doc-next" onPress={act(ctx => openDoc($, ctx, next.id))}>
            Siguiente ▶
          </Button>
        )}
      </Box>
    )
  }

  const confirmRow = (question: string, yes: string, run: (ctx: Ctx) => Promise<unknown>) => (
    <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap" borderStyle="round" borderColor={COLOR.red} padding={0.5}>
      <Text color={COLOR.red}>{question}</Text>
      <Button key="confirm-yes" onPress={act(run)}>
        {yes}
      </Button>
      <Button key="confirm-no" onPress={setScreen({ confirm: null })}>
        Cancelar
      </Button>
    </Box>
  )

  // ------------------------------------------------------------ no document: the batches, or one batch
  if (!doc || !draft || !specs) {
    if (batch && screen.batchId === batch.batch.id) {
      const docs = batch.documents
      const reading = docs.filter(d => d.state === 'queued' || d.state === 'extracting').length
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {reading > 0 && <Progress label="Leyendo (lectura simulada)" value={docs.length - reading} max={docs.length} valueText={`${docs.length - reading} de ${docs.length}`} />}
          <Box flexDirection="column" gap={0.5}>
            {docs.map(d => {
              const s = d.summary
              const lights = s ? (['red', 'orange'] as const).filter(l => s.fields[l] || s.tests[l]).map(l => `${(s.fields[l] ?? 0) + (s.tests[l] ?? 0)} ${LIGHTS[l]}`) : []
              return (
                <Button key={`doc-${d.id}`} plain onPress={act(ctx => openDoc($, ctx, d.id))}>
                  {`${d.position}. ${d.fileName.replace(/\.pdf$/, '')}`} <Text dimColor>{`· ${STATES[d.state] ?? d.state}${lights.length ? ` · ${lights.join(', ')}` : ''}`}</Text>
                </Button>
              )
            })}
          </Box>
          {screen.confirm === 'delete' ? (
            confirmRow(`¿Borrar el lote «${batch.batch.name}», sus ${docs.length} documentos y lo decidido en ellos? No se puede deshacer.`, 'Sí, borrar el lote', ctx => deleteBatchFromPanel($, ctx))
          ) : (
            <Box flexDirection="row" gap={1}>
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
        {batches.length === 0 && <Text dimColor>No hay lotes. Pide uno por chat («crea un lote con tres manuscritos en catalán que lea Qwen») o añade 5 al azar.</Text>}
        <Box flexDirection="column" gap={0.75}>
          {batches.map(b => {
            const done = b.states.approved + b.states.rejected
            const parts = Object.entries(b.states)
              .filter(([, c]) => c > 0)
              .map(([s, c]) => `${c} ${STATES[s] ?? s}`)
            return (
              <Box key={`batch-${b.id}`} flexDirection="column" gap={0.25}>
                <Button key={`open-${b.id}`} plain onPress={act(ctx => showBatch($, ctx, b.id))}>
                  {`«${b.name}»`} <Text dimColor>{`· ${b.provider === 'local' ? 'Qwen' : 'Gemini'} · ${parts.join(', ')}`}</Text>
                </Button>
                <Progress label={`${done} de ${b.documents} decididos`} value={done} max={Math.max(1, b.documents)} />
              </Box>
            )
          })}
        </Box>
        {screen.confirm === 'startOver' ? (
          confirmRow('¿Empezar de cero? Se borra este espacio de trabajo con todos sus lotes y decisiones.', 'Sí, empezar de cero', ctx => startOverFromPanel($, ctx))
        ) : (
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            <Button key="random-gemini" onPress={random('gemini')}>
              Añadir 5 al azar · Gemini
            </Button>
            <Button key="random-local" onPress={random('local')}>
              Añadir 5 al azar · Qwen
            </Button>
            <Button key="start-over" onPress={setScreen({ confirm: 'startOver' })}>
              Empezar de cero…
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

  function PictureView({ pic, wide }: { pic: Picture; wide: number }) {
    const rows = Math.max(4, Math.min(255, Math.round((wide * pic.height) / Math.max(1, pic.width) / 2)))
    return (
      <Box flexDirection="column" gap={0.25}>
        <Image key={`img-${pic.key}`} source={{ png: pic.png }} columns={Math.min(255, wide)} rows={rows} alt={pic.note} />
        <Text dimColor size="footnote">
          {pic.note}
        </Text>
      </Box>
    )
  }

  const pageView = (
    <Box flexDirection="column" gap={0.5}>
      {picture ? <PictureView pic={picture} wide={cols} /> : <Text dimColor>{`Cargando la página ${screen.page}…`}</Text>}
      {pages > 1 && (
        <Box flexDirection="row" gap={1} alignItems="center">
          <Button key="page-prev" onPress={act(ctx => turnPage($, ctx, screen.page - 1))}>
            ◀ Pág.
          </Button>
          <Text>{`Página ${screen.page} de ${pages}`}</Text>
          <Button key="page-next" onPress={act(ctx => turnPage($, ctx, screen.page + 1))}>
            Pág. ▶
          </Button>
        </Box>
      )}
    </Box>
  )

  const rowBg = (key: string) => (screen.touched.includes(key) ? TOUCHED_BG : screen.focus === key ? FOCUS_BG : undefined)

  function FieldRow({ item }: { item: Extract<Item, { kind: 'field' }> }) {
    const f = item.fused
    const value = draft!.values[item.key] ?? ''
    const changed = value.trim() !== (f.value ?? '').trim()
    const check = checkOf(item, draft!)
    const confirmed = draft!.confirmed.includes(item.key)
    const conflict = (f.reason === 'conflict' || f.reason === 'chosen_record' || f.reason === 'candidate_only') && f.ai && f.lis
    return (
      <Box key={`row-${item.key}`} flexDirection="row" alignItems="center" gap={1} flexWrap="wrap" backgroundColor={rowBg(item.key)} paddingX={0.5}>
        <Text color={COLOR[f.state]}>●</Text>
        <Button key={`focus-${item.key}`} plain dimColor onPress={act(ctx => focusItem($, ctx, item.key))}>
          {item.spec.label_es}
        </Button>
        <Text weight={changed ? 'semibold' : 'regular'} color={pendingKeys.has(item.key) ? COLOR[f.state === 'grey' ? 'red' : f.state] : undefined}>
          {value || '—'}
        </Text>
        {changed && <Text dimColor size="footnote">cambiado</Text>}
        {confirmed && <Text color={COLOR.green} size="footnote">✓ confirmado</Text>}
        {!doc!.readOnly && conflict && f.ai && f.lis && (
          <>
            <Button key={`ai-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => setValue(d, item.key, f.ai!.value), `${item.spec.label_es}: «${f.ai!.value}», el del volante.`))}>
              {`Volante: ${f.ai.value}`}
            </Button>
            <Button key={`lis-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => setValue(d, item.key, f.lis!.value), `${item.spec.label_es}: «${f.lis!.value}», el de los registros.`))}>
              {`Registros: ${f.lis.value}`}
            </Button>
          </>
        )}
        {!doc!.readOnly && check.confirmable && !confirmed && (
          <Button key={`confirm-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => confirm(d, item.key), `${item.spec.label_es}: confirmado tal como se propuso, «${f.value}».`))}>
            Confirmar
          </Button>
        )}
      </Box>
    )
  }

  function LineRow({ item }: { item: Extract<Item, { kind: 'test' }> }) {
    const m = item.line.mapping
    const codes = draft!.chosen[item.key]
    const dropped = codes === null
    const changed = !dropped && codesKey(codes) !== codesKey(m.codes)
    const check = checkOf(item, draft!)
    const confirmed = draft!.confirmed.includes(item.key)
    const label = `${item.index + 1}. ${item.line.text}`
    return (
      <Box key={`row-${item.key}`} flexDirection="row" alignItems="center" gap={1} flexWrap="wrap" backgroundColor={rowBg(item.key)} paddingX={0.5}>
        <Text color={COLOR[m.state]}>●</Text>
        <Button key={`focus-${item.key}`} plain dimColor onPress={act(ctx => focusItem($, ctx, item.key))}>
          {label}
        </Button>
        {dropped ? (
          <Text dimColor strikethrough>
            descartada
          </Text>
        ) : (codes ?? []).length === 0 ? (
          <Text color={COLOR.red}>sin códigos</Text>
        ) : (
          (codes ?? []).map(c =>
            doc!.readOnly ? (
              <Text>{`${c} ${draft!.names[c] ?? ''}`}</Text>
            ) : (
              <Button
                key={`code-${item.key}-${c}`}
                onPress={act(ctx => change($, ctx, 'panel', item.key, d => setCodes(d, item.key, (d.chosen[item.key] ?? []).filter(x => x !== c)), `${labelOf(item)}: quitado ${c}.`))}
              >
                {`${c} ${draft!.names[c] ?? ''} ×`}
              </Button>
            ),
          )
        )}
        {changed && <Text dimColor size="footnote">cambiado</Text>}
        {confirmed && <Text color={COLOR.green} size="footnote">✓ confirmado</Text>}
        {!doc!.readOnly && check.confirmable && !confirmed && (
          <Button key={`confirm-${item.key}`} onPress={act(ctx => change($, ctx, 'panel', item.key, d => confirm(d, item.key), `${labelOf(item)}: confirmada tal como se propuso.`))}>
            Confirmar
          </Button>
        )}
      </Box>
    )
  }

  const fieldItems = items.filter((i): i is Extract<Item, { kind: 'field' }> => i.kind === 'field')
  const lineItems = items.filter((i): i is Extract<Item, { kind: 'test' }> => i.kind === 'test')

  const links = (
    <Box flexDirection="column" gap={0.25}>
      <Text weight="semibold" size="footnote">
        Vinculaciones
      </Text>
      {(['patient', 'physician', 'insurer'] as const).map(kind => (
        <Box key={`link-${kind}`} flexDirection="row" gap={1} alignItems="center" backgroundColor={rowBg(`link:${kind}`)} paddingX={0.5}>
          <Text color={COLOR[draft.links[kind] === undefined ? doc.view.proposal.fused.links[kind].state : 'green']}>●</Text>
          <Text size="footnote">{linkText(doc.view, kind, draft.links[kind], doc.view.records)}</Text>
        </Box>
      ))}
    </Box>
  )

  const proposal = (
    <Box flexDirection="column" gap={0.75}>
      {links}
      {GROUPS.map(g => {
        const list = fieldItems.filter(f => f.spec.group === g.key)
        if (list.length === 0) return null
        return (
          <Box key={`group-${g.key}`} flexDirection="column" gap={0.25}>
            <Text weight="semibold" size="footnote">
              {g.label}
            </Text>
            {list.map(f => (
              <FieldRow item={f} />
            ))}
          </Box>
        )
      })}
      <Box flexDirection="column" gap={0.25}>
        <Text weight="semibold" size="footnote">{`Pruebas (${lineItems.length + draft.added.length})`}</Text>
        {lineItems.map(l => (
          <LineRow item={l} />
        ))}
        {draft.added.map((a, n) => (
          <Box key={`row-${a.key}`} flexDirection="row" gap={1} alignItems="center" backgroundColor={rowBg(a.key)} paddingX={0.5}>
            <Text color={COLOR.grey}>+</Text>
            <Text>{`${lineItems.length + n + 1}. ${a.text || 'prueba añadida'}`}</Text>
            <Text>{a.codes.length ? a.codes.map(c => `${c} ${draft.names[c] ?? ''}`).join(' · ') : 'sin códigos'}</Text>
            <Text dimColor size="footnote">
              añadida a mano
            </Text>
            {!doc.readOnly && (
              <Button key={`remove-${a.key}`} plain dimColor onPress={act(ctx => change($, ctx, 'panel', a.key, d => removeAdded(d, a.key), `Línea ${lineItems.length + n + 1} («${a.text}»): quitada.`))}>
                Quitar
              </Button>
            )}
          </Box>
        ))}
      </Box>
    </Box>
  )

  const detail = focused ? (
    <Box flexDirection="column" gap={0.25} borderStyle="round" borderColor={COLOR[lightOf(focused)]} padding={0.75}>
      <Text weight="semibold">{`${labelOf(focused)} · ${LIGHTS[lightOf(focused)]}`}</Text>
      {(focused.kind === 'field' ? explainField(focused, doc.view, draft) : explainLine(focused, doc.view, draft)).map((line, n) => (
        <Text size="footnote">
          {line}
        </Text>
      ))}
      {screen.zoom && crop && <PictureView pic={crop} wide={Math.max(20, cols - 4)} />}
      <Box flexDirection="row" gap={1}>
        {!screen.zoom && focused.place && (
          <Button key="zoom-on" onPress={act(ctx => focusItem($, ctx, focused.key, true))}>
            Ampliar
          </Button>
        )}
        <Button key="focus-off" plain dimColor onPress={act(ctx => focusItem($, ctx, null))}>
          Quitar resaltado
        </Button>
      </Box>
    </Box>
  ) : null

  const footer = doc.readOnly ? (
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
      <Box flexDirection="row" gap={1}>
        <Button key="reject-do" onPress={act(async ctx => rejectFromPanel($, ctx, (await read($, screenAtom)).rejectReason, (await read($, screenAtom)).rejectNote))}>
          Rechazar el documento
        </Button>
        <Button key="reject-cancel" onPress={setScreen({ rejecting: false })}>
          Cancelar
        </Button>
      </Box>
    </Box>
  ) : (
    <Box flexDirection="column" gap={0.5}>
      <Text color={pending.length ? COLOR.orange : COLOR.green}>
        {pending.length ? `Queda${pending.length === 1 ? '' : 'n'} ${pending.length} por resolver: ${pending.slice(0, 4).map(p => p.label).join(', ')}${pending.length > 4 ? '…' : ''}` : 'Nada por resolver: aprobar es cosa tuya.'}
      </Text>
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        <Button key="approve" variant={pending.length ? 'secondary' : 'primary'} onPress={act(ctx => approveFromPanel($, ctx))}>
          Aprobar
        </Button>
        <Button key="reject" onPress={setScreen({ rejecting: true })}>
          Rechazar…
        </Button>
        <Button key="later" onPress={act(ctx => showBatch($, ctx, doc.view.document.batchId))}>
          Dejar para luego
        </Button>
      </Box>
    </Box>
  )

  return (
    <Box flexDirection="column" gap={1}>
      {header}
      {footer}
      {pageView}
      {detail}
      {proposal}
      <LogView entries={logs[doc.view.document.id] ?? []} />
    </Box>
  )

  function LogView({ entries }: { entries: LogEntry[] }) {
    return (
      <Box flexDirection="column" gap={0.25}>
        <Text weight="semibold" size="footnote">
          Registro de cambios
        </Text>
        {entries.length === 0 ? (
          <Text dimColor size="footnote">
            Sin cambios todavía.
          </Text>
        ) : (
          [...entries]
            .reverse()
            .slice(0, 10)
            .map((l, n) => (
              <Text size="footnote">
                <Text dimColor>{time(l.at)}</Text> <Text weight="medium" color={l.by === 'claude' ? '#7c3aed' : undefined}>{l.who}</Text>
                {`: ${l.what}`}
              </Text>
            ))
        )}
      </Box>
    )
  }
}

