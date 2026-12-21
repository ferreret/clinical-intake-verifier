/**
 * The one real document (docs/claude-panel.md, "Data"): «crea un lote con el volante real»
 * makes a batch of it and of nothing else, unlocking the app's private set with the password
 * of the local configuration, which never reaches the chat; and the panel reaches no other
 * real document, from a private set or uploaded, whatever is asked. The documents here are
 * the fixture's synthetic ones posing as real.
 */
import { expect, test, type Engine } from 'claude-code/testing'

import type { BatchDoc } from '../types'
import { DOC_ID, deciding, fakeApp, PANE, type Sent } from './app'
import { BATCH, BUNDLED } from './fixture'

const PASSWORD = 'the-local-demo-password'
const REAL = 'volante-real.pdf'

/** A tool, called as the model calls it: by its listed name. */
async function say($: Engine, name: string, input: Record<string, unknown> = {}): Promise<string> {
  const r = (await $.tool.call({ tool: `mcp__verificador__${name}`, ...input } as never)) as { result?: unknown; text?: string }
  expect(typeof r.result).toBe('string')
  return String(r.text ?? '')
}

const start = ($: Engine) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: false })
const batchesMade = (sent: Sent[]) => sent.filter(s => s.method === 'POST' && s.path === '/api/batches')
/** The synthetic document of the fixture, alone in the batch, as the real volante. */
const realAlone = (r: BatchDoc) => (r.id === DOC_ID ? { ...r, position: 1, fileName: REAL, origin: 'private' as const } : null)

test('«crea un lote con el volante real»: a batch of it alone, unlocked with the local password', async ($, on) => {
  const sent = fakeApp(on, [], { privateSet: { password: PASSWORD, documents: [REAL] }, localPassword: `${PASSWORD}\nanything after the first line`, rows: realAlone })
  await start($)

  const made = await say($, 'crear_lote', { cantidad: 1, modelo: 'gemini', volante_real: true })
  expect(made).toMatch(/Volante real/)
  expect(made).toMatch(/volante-real/)

  // The set is unlocked with the file's first line, and the batch holds the real volante alone.
  expect(sent.filter(s => s.path === '/api/private-set')).toEqual([{ method: 'POST', path: '/api/private-set', body: { password: PASSWORD } }])
  expect(batchesMade(sent).map(s => s.body)).toEqual([{ provider: 'gemini', name: expect.any(String), documents: [], private: [REAL] }])

  // It opens, and is worked on like any other.
  expect(await say($, 'ir_a_documento', { a: 'posicion', posicion: 1 })).toMatch(/volante-real/)
  expect(sent.some(s => s.path === `/api/documents/${DOC_ID}/open`)).toBe(true)
  expect(await say($, 'que_queda')).not.toBe('')
  // The panel says what it shows: not synthetic data.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^volante real, anonimizado$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^datos sintéticos$/ })).toBeUndefined()
  await ui.unmount()

  // The password is never said: not in an answer, nor anywhere but the one request.
  for (const t of ['ver_lotes', 'abrir_lote', 'resumen_documento', 'vinculaciones']) expect(await say($, t)).not.toContain(PASSWORD)
  expect(sent.filter(s => JSON.stringify(s).includes(PASSWORD)).map(s => s.path)).toEqual(['/api/private-set'])

  // A second batch needs no new unlock; and nothing decides.
  await say($, 'crear_lote', { cantidad: 1, modelo: 'gemini', volante_real: true })
  expect(sent.filter(s => s.path === '/api/private-set')).toHaveLength(1)
  expect(sent.filter(deciding)).toEqual([])
})

test('the real volante is refused, and nothing made, when the app offers it with others, another one, or no password', async ($, on) => {
  let offered: string[] = []
  let local: string | undefined = PASSWORD
  // One app whose set and local file each case sets: the hooks read them when called.
  const sent = fakeApp(on, [], {
    get privateSet() {
      return { password: PASSWORD, documents: offered }
    },
    get localPassword() {
      return local
    },
  })
  await start($)

  offered = ['hw001.pdf', REAL]
  expect(await say($, 'crear_lote', { cantidad: 1, modelo: 'gemini', volante_real: true })).toMatch(/2 documentos reales.*solo cuando es el único.*No he creado nada/s)
  offered = ['volante-001.pdf']
  expect(await say($, 'crear_lote', { cantidad: 1, modelo: 'gemini', volante_real: true })).toMatch(/1 documento real\b.*No he creado nada/s)
  offered = [REAL]
  expect(await say($, 'crear_lote', { cantidad: 1, modelo: 'qwen', volante_real: true })).toMatch(/solo está grabada la lectura de Gemini/)
  expect(batchesMade(sent)).toEqual([])
})

test('without the local password, or with another, the set stays locked and nothing is made', async ($, on) => {
  let local: string | undefined
  const sent = fakeApp(on, [], {
    privateSet: { password: PASSWORD, documents: [REAL] },
    get localPassword() {
      return local
    },
  })
  await start($)

  expect(await say($, 'crear_lote', { cantidad: 1, modelo: 'gemini', volante_real: true })).toMatch(/No encuentro la contraseña/)
  expect(sent.filter(s => s.path === '/api/private-set')).toEqual([])
  local = 'not-the-apps-password'
  expect(await say($, 'crear_lote', { cantidad: 1, modelo: 'gemini', volante_real: true })).toMatch(/no es la de la app/)
  expect(batchesMade(sent)).toEqual([])
})

test('no other real document is reached: synthetic batches take none, and none is opened', async ($, on) => {
  // The app offers real documents besides the volante; the batch lists one from a private set and an upload.
  const others: Record<number, Partial<BatchDoc>> = { 1: { fileName: 'hw001.pdf', origin: 'private' }, 3: { fileName: 'escaneo.pdf', origin: 'upload' } }
  const sent = fakeApp(on, [], {
    privateSet: { password: PASSWORD, documents: ['hw001.pdf', 'volante-001.pdf', REAL] },
    localPassword: PASSWORD,
    rows: r => ({ ...r, ...others[r.position] }),
  })
  await start($)
  // The set unlocked, as another client of the app could leave it.
  await say($, 'crear_lote', { cantidad: 1, modelo: 'gemini', volante_real: true })

  // Whatever is asked for in words, a synthetic batch takes only synthetic documents.
  const synthetic = new Set(BUNDLED.documents.map(d => d.name))
  for (const words of [
    { cantidad: 50, modelo: 'gemini', al_azar: true },
    { cantidad: 3, modelo: 'gemini', nombres: ['hw001', 'volante-001', 'volante-real', 'synth-000011'] },
    { cantidad: 5, modelo: 'gemini', manuscritos: true, escaneados: true },
    { cantidad: 3, modelo: 'qwen', manuscritos: true, idioma: 'ca' },
  ]) {
    await say($, 'crear_lote', words)
  }
  const bodies = batchesMade(sent).map(s => s.body as { documents: string[]; private?: string[] })
  expect(bodies.length).toBe(4)
  for (const b of bodies) {
    expect(b.private).toBeUndefined()
    for (const d of b.documents) expect(synthetic.has(d)).toBe(true)
  }

  // In a batch that lists other real documents, those are not opened, nor anything of them asked
  // for; the synthetic one opens.
  const ids = (BATCH.documents as BatchDoc[]).filter(r => r.position in others).map(r => r.id)
  for (const posicion of [1, 3]) expect(await say($, 'ir_a_documento', { a: 'posicion', posicion })).toMatch(/no es el volante real: el panel no lo abre/)
  expect(sent.filter(s => ids.some(id => s.path.includes(id)))).toEqual([])
  expect(await say($, 'ir_a_documento', { a: 'posicion', posicion: 2 })).toMatch(/Abierto el 2/)
})
