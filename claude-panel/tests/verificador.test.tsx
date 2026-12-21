/**
 * The mod's rule, checked: the chat reads, explains and applies what the technician dictates,
 * and every change it makes is logged with its author; deciding on a document and throwing
 * work away are the panel's buttons alone (docs/claude-panel.md, "The rule").
 */
import { expect, test, type Engine } from 'claude-code/testing'

import { TOOLS } from '../hooks/tools'
import { pendingOf, specsFrom } from '../hooks/work'
import { BATCH_ID, DOC_ID, deciding, fakeApp, PANE, TECHNICIAN, watch, type Seen } from './app'
import { FIELDS } from './fixture'


const DICTATED_BY = `Claude, dictado por ${TECHNICIAN}`
const IN_PANEL = `${TECHNICIAN}, en el panel`


/** A tool, called as the model calls it: by its listed name. */
async function say($: Engine, name: string, input: Record<string, unknown> = {}): Promise<string> {
  const r = (await $.tool.call({ tool: `mcp__verificador__${name}`, ...input } as never)) as { result?: unknown; text?: string }
  // A registered tool's result is its text: the engine refuses any other shape.
  expect(typeof r.result).toBe('string')
  return String(r.text ?? '')
}

/** The demo's start, by chat: a batch of three handwritten Catalan documents, and its second one open. */
async function openTheDemoDocument($: Engine) {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await say($, 'crear_lote', { cantidad: 3, modelo: 'qwen', manuscritos: true, idioma: 'ca' })
  return say($, 'ir_a_documento', { posicion: 2 })
}

/** Confirms, one named item at a time, whatever is still pending: as the technician would dictate it. */
async function confirmTheRest($: Engine, seen: Seen) {
  const left = pendingOf(seen.doc!.view, specsFrom(JSON.stringify(FIELDS)), seen.draft!)
  for (const p of left) {
    const line = /^t:(\d+)$/.exec(p.key)
    await say($, 'confirmar', line ? { linea: Number(line[1]) + 1 } : { campo: p.key.slice(2) })
  }
  return left
}

test('the registered tools are the chat\'s: none approves, rejects, deletes or starts over', async ($, on) => {
  const registered: string[] = []
  fakeApp(on, registered)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })

  expect(registered).toEqual(TOOLS.map(t => t.spec.name))
  for (const name of registered) expect(name).not.toMatch(/aprob|rechaz|borr|elimin|empez|descart.*lote|approve|reject|delete/i)
})

test('the whole demo by chat reaches ready-to-approve, and no tool ever decides', async ($, on) => {
  const sent = fakeApp(on)
  const seen = watch(on)

  expect(await openTheDemoDocument($)).toMatch(/synth-000011/)
  const created = sent.find(s => s.method === 'POST' && s.path === '/api/batches')
  expect(created?.body).toEqual({ provider: 'local', name: expect.any(String), documents: ['synth-000010.pdf', 'synth-000011.pdf', 'synth-000012.pdf'] })

  expect(await say($, 'resumen_documento')).toMatch(/Fecha de nacimiento/)
  expect(await say($, 'que_queda')).toMatch(/Fecha de nacimiento/)
  expect(await say($, 'detalle_campo', { campo: 'la fecha' })).toMatch(/04\/04\/2006/)
  expect(await say($, 'elegir_fuente', { campo: 'la fecha', fuente: 'volante' })).toMatch(/04\/04\/2006/)
  expect(await say($, 'explicar_linea', { linea: 9 })).toMatch(/AL9088/)
  expect(await say($, 'buscar_en_catalogo', { texto: 'IgE merluza' })).toMatch(/AL9771/)
  expect(await say($, 'cambiar_codigos', { linea: 13, poner: ['AL9771'] })).toMatch(/AL9771/)
  expect(await say($, 'resaltar', { campo: 'edad' })).toMatch(/resaltado/)

  // The rest, one item at a time, each named.
  expect((await confirmTheRest($, seen)).length).toBeGreaterThan(0)
  expect(await say($, 'que_queda')).toMatch(/No queda nada por resolver.*pulsa Aprobar en el panel/s)

  // Every other tool too, with what a person might say: still nothing decides.
  for (const t of TOOLS) await say($, t.spec.name, { campo: 'fecha', linea: 1, texto: 'sodio', valor: '1', fuente: 'registros' })
  expect(sent.filter(deciding)).toEqual([])

  // Every change the chat made carries the technician who dictated it.
  const logged = seen.allLogs().filter(l => l.by === 'claude')
  expect(logged.length).toBeGreaterThan(5)
  for (const l of logged) expect(l.who).toBe(DICTATED_BY)
})

test('every tool that changes something logs its author', async ($, on) => {
  fakeApp(on)
  const seen = watch(on)
  await openTheDemoDocument($)
  // What the technician would dictate to each; a changing tool missing here fails the test.
  const CASES: Record<string, Record<string, unknown>> = {
    crear_lote: { cantidad: 3, modelo: 'qwen', manuscritos: true, idioma: 'ca' },
    poner_valor: { campo: 'edad', valor: '20' },
    elegir_fuente: { campo: 'la fecha', fuente: 'registros' },
    volver_a_lo_propuesto: { campo: 'edad' },
    confirmar: { linea: 9 },
    cambiar_codigos: { linea: 13, poner: ['AL9771'] },
    elegir_registro: { tipo: 'paciente', registro: 'Rosario Torrecilla' },
    descartar_linea: { linea: 3 },
    anadir_prueba: { texto: 'IgE merluza', codigos: ['AL9771'] },
  }
  for (const t of TOOLS.filter(t => t.changes)) {
    expect({ tool: t.spec.name, hasCase: t.spec.name in CASES }).toEqual({ tool: t.spec.name, hasCase: true })
    if (t.spec.name !== 'crear_lote') await say($, 'ir_a_documento', { posicion: 2 })
    const before = seen.allLogs().length
    await say($, t.spec.name, CASES[t.spec.name])
    const added = seen.allLogs().slice(before)
    expect({ tool: t.spec.name, authors: added.map(l => l.who) }).toEqual({ tool: t.spec.name, authors: [DICTATED_BY] })
  }
  // And a tool that only reads leaves no entry.
  const before = seen.allLogs().length
  for (const t of TOOLS.filter(t => !t.changes && t.spec.name !== 'ir_a_documento')) await say($, t.spec.name, { campo: 'fecha', linea: 1, texto: 'sodio' })
  expect(seen.allLogs().length).toBe(before)
})

test('the panel draws on the terminal and the desktop, and its presses are the technician\'s', async ($, on) => {
  const sent = fakeApp(on)
  const seen = watch(on)
  // The engine's own start and end of a turn, beneath the mod's hooks, as fakeApp is the app.
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await openTheDemoDocument($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /POR RESOLVER/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Fecha de nacimiento/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^datos sintéticos$/ })).toBeDefined()
    // A long list does not push the rest out of view: what needs a decision first, eight rows
    // at most, and how many wait below (this document has ten).
    const rows = (await ui.findAll({ type: 'Box' })).filter(b => b.key?.startsWith('row-'))
    expect(rows.length).toBe(8)
    expect(rows.slice(0, 2).map(r => r.key)).toEqual(['row-f:FechaNacimiento', expect.stringMatching(/^row-t:/)])
    expect(await ui.find({ type: 'Text', text: /^Y 2 más: salen según resuelves/ })).toBeDefined()
    expect(await ui.find({ key: 'approve' })).toBeDefined()
    expect(await ui.find({ key: 'reject' })).toBeDefined()
    await ui.unmount()
  }

  // Wide, the page sits beside the work, no taller than the panel; narrow, it shows on request.
  const wide = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 140, scroll: { offset: 0, bodyRows: 40 } } })
  const page = await wide.find({ type: 'Image', key: 'page' })
  const pageRows = Number(page?.props.rows)
  expect(pageRows).toBeGreaterThan(10)
  expect(pageRows).toBeLessThanOrEqual(40)
  expect(await wide.find({ key: 'page-toggle' })).toBeUndefined()
  expect(await wide.find({ key: 'seat-full' })).toBeDefined()
  await wide.unmount()
  const narrow = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await narrow.find({ type: 'Image', key: 'page' })).toBeUndefined()
  await narrow.press({ key: 'page-toggle' })
  expect(await narrow.find({ type: 'Image', key: 'page' })).toBeDefined()
  // The item being talked about shows its crop in the detail.
  await narrow.press({ key: 'focus-f:FechaNacimiento' })
  expect(await narrow.find({ type: 'Image', key: 'crop' })).toBeDefined()
  // The whole request is in view, unfolded: a green field and every line, with its codes.
  expect(await narrow.find({ key: 'focus-f:Paciente' })).toBeUndefined()
  expect(await narrow.find({ key: 'see-f:Paciente' })).toBeDefined()
  expect(await narrow.find({ key: 'see-f:FechaNacimiento' })).toBeDefined()
  expect((await narrow.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('see-t:')).length).toBe(21)
  expect(await narrow.find({ type: 'Text', text: /^AL9088$/ })).toBeDefined()
  // Beside the chat, the conversation is not repeated.
  expect(await narrow.find({ type: 'Text', text: /LA CONVERSACIÓN/ })).toBeUndefined()
  await narrow.unmount()

  // With the whole window the chat is hidden: the panel shows what was asked and answered.
  await $.turn.start({ text: '¿Qué me queda?', turnId: 'turn-1' })
  const full = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'full', bodyColumns: 160, scroll: { offset: 0, bodyRows: 45 } } })
  expect(await full.find({ type: 'Text', text: /LA CONVERSACIÓN/ })).toBeDefined()
  expect(await full.find({ type: 'Text', text: /¿Qué me queda\?/ })).toBeDefined()
  expect(await full.find({ type: 'Text', text: /Claude está en ello/ })).toBeDefined()
  await $.turn.complete({ answer: 'Quedan **3** cosas:\n- la fecha\n- la edad', turnId: 'turn-1', durationMs: 10, isAborted: false, reason: 'answer' })
  await full.unmount()
  const answered = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'full', bodyColumns: 160, scroll: { offset: 0, bodyRows: 45 } } })
  expect(await answered.find({ type: 'Text', text: /^Quedan 3 cosas:$/ })).toBeDefined()
  expect(await answered.find({ type: 'Text', text: /^• la edad$/ })).toBeDefined()
  expect(await answered.find({ type: 'Text', text: /Claude está en ello/ })).toBeUndefined()
  await answered.unmount()
  // By voice, what was said comes after the app's notes: the panel quotes what was said, not
  // the question before it.
  await $.turn.start({
    text: '<system-reminder>\nThe first line of text after this note came from a voice call.\n</system-reminder>\n\nSpoken on a voice call, by a caller who may not know of the latest messages above: Vamos a verificar el lote pendiente.',
    turnId: 'turn-2',
  })
  const spoken = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'full', bodyColumns: 160, scroll: { offset: 0, bodyRows: 45 } } })
  expect(await spoken.find({ type: 'Text', text: /Vamos a verificar el lote pendiente\.$/ })).toBeDefined()
  expect(await spoken.find({ type: 'Text', text: /system-reminder|Spoken on|^(Tú: )?¿Qué me queda\?$/ })).toBeUndefined()
  await spoken.unmount()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'ai-f:FechaNacimiento' })
  const last = seen.allLogs().at(-1)
  expect(last?.who).toBe(IN_PANEL)
  expect(last?.what).toMatch(/04\/04\/2006/)

  // Aprobar with things still to see says what is missing and sends nothing.
  await ui.press({ key: 'approve' })
  expect(sent.filter(deciding)).toEqual([])
  await ui.unmount()
})

test('approving is a press in the panel: it sends the values and codes shown', async ($, on) => {
  const sent = fakeApp(on)
  const seen = watch(on)
  await openTheDemoDocument($)
  await say($, 'elegir_fuente', { campo: 'la fecha', fuente: 'volante' })
  await say($, 'cambiar_codigos', { linea: 13, poner: ['AL9771'] })
  await confirmTheRest($, seen)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'approve' })
  const approved = sent.filter(deciding)
  expect(approved.map(s => `${s.method} ${s.path}`)).toEqual([`POST /api/documents/${DOC_ID}/approve`])
  const body = approved[0]!.body as { fields: Record<string, string | null>; lines: string[][] }
  expect(body.fields.FechaNacimiento).toBe('04/04/2006')
  expect(body.lines[12]).toEqual(['AL9771'])
  const mine = seen.allLogs().filter(l => /Aprobado/.test(l.what))
  expect(mine.map(l => l.who)).toEqual([IN_PANEL, IN_PANEL])
  await ui.unmount()
})

test('while the panel is open, a shell command that would decide through the API is refused', async ($, on) => {
  fakeApp(on)
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: 'ran' } }))
  await openTheDemoDocument($)
  const refused = (await $.tool.call({ tool: 'Bash', command: `curl -s -X POST http://localhost:3000/api/documents/${DOC_ID}/approve -d '{}'` })) as { deny?: string }
  expect(String(refused.deny)).toMatch(/botones del panel/)
  const deleting = (await $.tool.call({ tool: 'Bash', command: 'curl -X DELETE localhost:3000/api/batches/x' })) as { deny?: string }
  expect(deleting.deny).toBeDefined()
  const fine = (await $.tool.call({ tool: 'Bash', command: 'curl -s localhost:3000/api/batches' })) as { deny?: string }
  expect(fine.deny).toBeUndefined()
})

test('Claude reads the document itself, as a second opinion that changes nothing', async ($, on) => {
  const sent = fakeApp(on)
  const seen = watch(on)
  await openTheDemoDocument($)
  const before = seen.allLogs().length
  const from = sent.length
  for (const input of [{ campo: 'la fecha' }, { linea: 13 }, { pagina: 2 }]) {
    const r = (await $.tool.call({ tool: 'mcp__verificador__ver_volante', ...input } as never)) as { text?: string; content?: { type: string }[] }
    expect(r.content?.filter(c => c.type === 'image').length).toBe(1)
    expect(String(r.text)).toMatch(/segunda opinión/)
  }
  expect(seen.allLogs().length).toBe(before)
  expect(sent.slice(from).filter(s => s.method !== 'GET')).toEqual([])
})

test('records and lines by chat: links, a line dropped and one added, each logged', async ($, on) => {
  fakeApp(on)
  const seen = watch(on)
  await openTheDemoDocument($)
  expect(await say($, 'vinculaciones')).toMatch(/Paciente: enlazado con Rosario Torrecilla Tovar/)
  expect(await say($, 'buscar_en_lis', { tipo: 'medico', texto: 'Plinio' })).toMatch(/M0006, Plinio Díez Chacón/)
  expect(await say($, 'elegir_registro', { tipo: 'mutua', ninguno: true })).toMatch(/La mutua: sin registro, es nuevo/)
  expect(await say($, 'elegir_registro', { tipo: 'medico', registro: 'M0006' })).toMatch(/enlazado con Plinio Díez Chacón/)
  expect(await say($, 'descartar_linea', { linea: 3 })).toMatch(/descartada/)
  expect(seen.draft?.chosen['t:2']).toBeNull()
  expect(await say($, 'descartar_linea', { linea: 3, recuperar: true })).toMatch(/recuperada/)
  expect(seen.draft?.chosen['t:2']).toEqual(['BQ6057'])
  expect(await say($, 'anadir_prueba', { texto: 'IgE merluza', codigos: ['XX0000'] })).toMatch(/No están en el catálogo/)
  expect(await say($, 'anadir_prueba', { texto: 'IgE merluza', codigos: ['AL9771'] })).toMatch(/línea 22/)
  expect(seen.draft?.added.map(a => a.codes)).toEqual([['AL9771']])
  expect(await say($, 'descartar_linea', { linea: 22 })).toMatch(/quitada/)
  expect(seen.draft?.added).toEqual([])
  const logged = seen.allLogs().filter(l => l.by === 'claude').slice(-7)
  expect(logged.map(l => l.who)).toEqual(Array(7).fill(DICTATED_BY))
})

test('deleting a batch and starting over are the panel\'s, each after a confirmation', async ($, on) => {
  const sent = fakeApp(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
  await say($, 'crear_lote', { cantidad: 3, modelo: 'qwen', manuscritos: true, idioma: 'ca' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'batch-delete' })
  expect(sent.filter(deciding)).toEqual([])
  expect(await ui.find({ key: 'confirm-yes' })).toBeDefined()
  await ui.press({ key: 'confirm-yes' })
  expect(sent.filter(deciding).map(s => `${s.method} ${s.path}`)).toEqual([`DELETE /api/batches/${BATCH_ID}`])
  await ui.press({ key: 'start-over' })
  await ui.press({ key: 'confirm-yes' })
  expect(sent.filter(deciding).map(s => s.method + ' ' + s.path).at(-1)).toBe('DELETE /api/session')
  await ui.unmount()
})
