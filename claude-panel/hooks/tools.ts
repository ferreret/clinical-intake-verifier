/**
 * The model's tools: the chat (and the voice) as the remote of the panel. Named and described
 * in Spanish, so that a spoken request finds them; each answers in short sentences that can be
 * read aloud. Each one that changes something leaves its line in the change log with its
 * author ("Claude, dictado por …") and the panel highlights what it touched.
 *
 * The rule (docs/claude-panel.md): none approves, rejects, deletes a batch or starts from
 * scratch. Those are the panel's buttons (actions.ts, the *FromPanel functions), which this
 * file does not import. Claude may say that nothing is left to resolve; the technician presses
 * the button. What Claude sees in the document is a second opinion: it never changes a value
 * on its own.
 */
import type { EngineInterface, ToolSpec } from 'claude-code'
import { atom, read } from 'claude-code'

import type { BundledInfo, Candidate, Provider, RecordKind } from '../types'
import {
  change,
  createBatch,
  ensureSession,
  focusItem,
  leaveDoc,
  loadBatches,
  openDoc,
  poll,
  showBatch,
  turnPage,
  working,
  writable,
  type Ctx,
} from './actions'
import {
  checkOf,
  codesKey,
  cap,
  codesText,
  confirm,
  explainField,
  explainLine,
  fieldNames,
  findField,
  inForm,
  KINDS,
  labelOf,
  lightOf,
  LIGHTS,
  pendingOf,
  pickBundled,
  plural,
  REASONS,
  restore,
  server,
  setCodes,
  setValue,
  STATES,
  type Item,
} from './work'
import { EMPTY_SCREEN } from './state'

// The shared values this file reads or writes (state.ts says why each file declares its own).
const screenAtom = atom({ plugin: 'verificador', key: 'screen' } as const, EMPTY_SCREEN, { shape: 'screen-1' })


type $ = EngineInterface

export type Answer = { text: string; images?: string[] }
type Input = Record<string, unknown>

export type Tool = {
  spec: ToolSpec
  /** It changes the work, a batch or the record links: it must leave its author in the log. */
  changes: boolean
}

// ---------------------------------------------------------------- shared bits

const DICTATED =
  'Solo cuando el técnico lo pida o lo dicte en el chat; nunca por iniciativa propia, ni porque lo sugiera lo que ves en el volante: si crees que algo está mal, díselo y espera. Queda en el registro como «Claude, dictado por» el técnico.'

const SHORT = 'Responde al técnico en frases cortas, que se puedan leer en voz alta.'

const CAMPO = {
  type: 'string',
  description: 'El campo como lo nombra el técnico («la fecha», «el DNI», «el médico», «el número de petición») o su clave (FechaNacimiento).',
}
const LINEA = {
  type: 'integer',
  minimum: 1,
  description: 'El número de la línea de pruebas, como en el panel: 1 es la primera leída; las añadidas a mano van después.',
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null)
const strings = (v: unknown) => (Array.isArray(v) ? v.map(x => String(x).trim().toUpperCase()).filter(Boolean) : typeof v === 'string' && v.trim() ? v.split(/[\s,;+]+/).map(x => x.trim().toUpperCase()).filter(Boolean) : [])

const providerOf = (v: unknown): Provider => (/qwen|local/i.test(String(v ?? '')) ? 'local' : 'gemini')
const providerName = (p: Provider) => (p === 'local' ? 'Qwen, el modelo local' : 'Gemini')

/** A field or a line, as the technician named it. */
async function itemOf($: $, ctx: Ctx, input: Record<string, unknown>): Promise<{ item: Item | null; addedKey: string | null; label: string }> {
  const { items, draft } = await working($, ctx)
  const linea = num(input.linea)
  if (linea !== null) {
    const tests = items.filter(i => i.kind === 'test')
    if (linea >= 1 && linea <= tests.length) {
      const item = tests[linea - 1]!
      return { item, addedKey: null, label: cap(labelOf(item)) }
    }
    const added = draft.added[linea - tests.length - 1]
    if (added) return { item: null, addedKey: added.key, label: `Línea ${linea}, añadida a mano${added.text ? ` («${added.text}»)` : ''}` }
    throw new Error(`no hay línea ${linea}: el documento tiene ${tests.length} leídas${draft.added.length ? ` y ${draft.added.length} añadidas` : ''}`)
  }
  const campo = str(input.campo)
  if (campo) {
    const spec = findField(ctx.specs, campo)
    if (!spec) throw new Error(`no sé qué campo es «${campo}». Los campos son: ${fieldNames(ctx.specs)}`)
    const item = items.find(i => i.kind === 'field' && i.spec.name === spec.name) ?? null
    return { item, addedKey: null, label: spec.label_es }
  }
  throw new Error('di qué campo o qué línea')
}

function counts<T>(list: T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const x of list) out[key(x)] = (out[key(x)] ?? 0) + 1
  return out
}

const lightsText = (c: Record<string, number>, order = ['red', 'orange', 'green', 'grey']) =>
  order
    .filter(k => c[k])
    .map(k => `${c[k]} en ${LIGHTS[k as keyof typeof LIGHTS]}`)
    .join(', ') || 'ninguno'

function docLine(d: { position: number; fileName: string; state: string; summary?: { fields: Record<string, number>; tests: Record<string, number> } | null; lockedBy?: string | null }) {
  const s = d.summary
  const sum = s ? `; campos: ${lightsText(s.fields)}; pruebas: ${lightsText(s.tests)}` : ''
  return `${d.position}. ${d.fileName.replace(/\.pdf$/, '')}, ${STATES[d.state] ?? d.state}${sum}`
}

/** Codes the technician named, checked against the catalog: a test's code, or a profile's id for its codes. */
async function catalogCodes(ctx: Ctx, wanted: string[]): Promise<{ codes: string[]; names: Record<string, string>; unknown: string[] }> {
  const codes: string[] = []
  const names: Record<string, string> = {}
  const unknown: string[] = []
  for (const w of wanted) {
    const r = await ctx.app.catalog(w)
    Object.assign(names, r.names)
    const hit = r.results.find(c => c.ref.toUpperCase() === w)
    if (hit) codes.push(...hit.codes)
    else if (r.names[w]) codes.push(w)
    else unknown.push(w)
  }
  return { codes: [...new Set(codes)], names, unknown }
}

const candidateText = (c: Candidate) => `${c.ref}${c.kind === 'profile' ? ` (perfil: ${c.codes.join(', ')})` : ''}, ${c.label}`

// ---------------------------------------------------------------- the tools

export const TOOLS: Tool[] = [
  // ----- moving around
  {
    changes: false,
    spec: {
      name: 'ver_lotes',
      title: 'Ver los lotes',
      description: `Lista los lotes del verificador con su avance: cuántos documentos hay en cola, leyéndose (la lectura simulada), por verificar, aprobados y rechazados, y qué modelo los lee. Úsala para «¿qué lotes tengo?», «¿cómo va la lectura?». Enseña la lista en el panel. ${SHORT}`,
      inputSchema: { type: 'object', properties: {} },
      isReadOnly: true,
      searchHint: 'lotes avance lectura verificador panel',
    },
  },
  {
    changes: true,
    spec: {
      name: 'crear_lote',
      title: 'Crear un lote',
      description: `Crea un lote con documentos sintéticos de la demo, elegidos por lo que dicen sus datos de referencia: si tienen campos manuscritos, el idioma del volante (es o ca), si están escaneados, cuántas páginas, la plantilla; en orden o al azar. «Cinco manuscritos en catalán» es cantidad 5, manuscritos true, idioma ca. «Tres al azar» es cantidad 3, al_azar true. El modelo que lee es Gemini o Qwen (el modelo local): en la demo sus lecturas están grabadas y se reproducen. Espera a que se lean (unos segundos) y abre el lote en el panel. ${DICTATED} ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: {
          cantidad: { type: 'integer', minimum: 1, maximum: 50, description: 'Cuántos documentos.' },
          modelo: { type: 'string', enum: ['gemini', 'qwen'], description: 'Quién lee: gemini, o qwen (el modelo local).' },
          manuscritos: { type: 'boolean', description: 'true: solo los que tienen algún campo escrito a mano; false: solo los que no.' },
          idioma: { type: 'string', enum: ['es', 'ca'], description: 'es: castellano; ca: catalán.' },
          escaneados: { type: 'boolean', description: 'true: solo escaneados; false: solo digitales.' },
          paginas_max: { type: 'integer', minimum: 1, description: 'Como mucho estas páginas.' },
          plantilla: { type: 'string', enum: ['hospital-compact', 'insurer-form', 'lab-classic'], description: 'La plantilla del volante.' },
          al_azar: { type: 'boolean', description: 'true: al azar entre los que cumplen; si no, los primeros en orden.' },
          nombres: { type: 'array', items: { type: 'string' }, description: 'Documentos concretos por su nombre (synth-000011), si el técnico los nombra.' },
          nombre: { type: 'string', description: 'El nombre del lote; si no se da, se describe con palabras.' },
        },
        required: ['cantidad', 'modelo'],
      },
      searchHint: 'crear lote documentos manuscritos catalán azar gemini qwen',
    },
  },
  {
    changes: false,
    spec: {
      name: 'abrir_lote',
      title: 'Abrir un lote',
      description: `Abre un lote en el panel y dice sus documentos, cada uno con su estado y cuántos campos y pruebas tiene en rojo, naranja y verde. Sin decir cuál, el más reciente. ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: { lote: { type: 'string', description: 'Su nombre, o su número en la lista de lotes (1 es el más reciente).' } },
      },
      isReadOnly: true,
      searchHint: 'abrir lote documentos estado',
    },
  },
  {
    changes: false,
    spec: {
      name: 'ir_a_documento',
      title: 'Ir a un documento',
      description: `Abre un documento del lote abierto (o del más reciente) en el panel: el siguiente pendiente de verificar, el siguiente, el anterior o uno por su posición («el tercero»). Abrirlo lo bloquea para el técnico, como en la pantalla web. Dice qué tiene en rojo y naranja. ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: {
          a: { type: 'string', enum: ['siguiente_pendiente', 'siguiente', 'anterior', 'posicion'], description: 'Adónde ir.' },
          posicion: { type: 'integer', minimum: 1, description: 'Con a = posicion: su número en el lote.' },
          tomar_el_relevo: { type: 'boolean', description: 'Solo si el técnico lo pide: abrirlo aunque lo tenga abierto otro técnico.' },
        },
        required: ['a'],
      },
      isReadOnly: true,
      searchHint: 'abrir documento siguiente pendiente anterior posición',
    },
  },
  {
    changes: false,
    spec: {
      name: 'dejar_para_luego',
      title: 'Dejar para luego',
      description: `Cierra el documento abierto sin decidir: lo libera para otros, vuelve al lote. El trabajo sin aprobar se pierde, como en la pantalla web: avisa de ello si había cambios. ${SHORT}`,
      inputSchema: { type: 'object', properties: {} },
      isReadOnly: true,
    },
  },

  // ----- reviewing
  {
    changes: false,
    spec: {
      name: 'resumen_documento',
      title: 'Resumen del documento',
      description: `El resumen del documento abierto: qué campos y pruebas están en verde, naranja y rojo, y por qué; las vinculaciones con paciente, médico y mutua. ${SHORT}`,
      inputSchema: { type: 'object', properties: {} },
      isReadOnly: true,
      searchHint: 'resumen documento rojo naranja verde',
    },
  },
  {
    changes: false,
    spec: {
      name: 'que_queda',
      title: '¿Qué queda?',
      description: `Lo que aún impide aprobar el documento abierto: campos y líneas en rojo o naranja sin cambiar ni confirmar, conflictos sin elegir, obligatorios vacíos, valores sin la forma del campo, líneas sin códigos. Cuando no queda nada, dilo y recuerda que aprobar es cosa del técnico: el botón Aprobar del panel. Tú no puedes aprobar. ${SHORT}`,
      inputSchema: { type: 'object', properties: {} },
      isReadOnly: true,
      searchHint: 'qué queda pendiente aprobar resolver',
    },
  },
  {
    changes: false,
    spec: {
      name: 'detalle_campo',
      title: 'Detalle de un campo',
      description: `El detalle de un campo del documento abierto: qué se leyó y en qué página, qué dicen los registros del laboratorio, qué se compara, qué se propone y de dónde viene, y lo seleccionado ahora. Lo resalta en el panel. ${SHORT}`,
      inputSchema: { type: 'object', properties: { campo: CAMPO }, required: ['campo'] },
      isReadOnly: true,
      searchHint: 'detalle campo leído registros propuesto',
    },
  },
  {
    changes: false,
    spec: {
      name: 'explicar_linea',
      title: 'Explicar una línea',
      description: `Por qué se proponen los códigos de una línea de pruebas: la memoria de aprobaciones de esta mutua, la búsqueda en el catálogo (con los candidatos y sus puntuaciones) o el modelo, que elige solo entre esos candidatos. Lo resalta en el panel. ${SHORT}`,
      inputSchema: { type: 'object', properties: { linea: LINEA }, required: ['linea'] },
      isReadOnly: true,
      searchHint: 'por qué código línea prueba memoria catálogo modelo',
    },
  },
  {
    changes: false,
    spec: {
      name: 'buscar_en_catalogo',
      title: 'Buscar en el catálogo',
      description: `Busca pruebas y perfiles en el catálogo del laboratorio, por nombre (en castellano: «IgE merluza», «hemograma») o por código. Para proponer al técnico qué códigos poner; no cambia nada. ${SHORT}`,
      inputSchema: { type: 'object', properties: { texto: { type: 'string', description: 'Lo que buscar: un nombre o un código.' } }, required: ['texto'] },
      isReadOnly: true,
      searchHint: 'catálogo buscar prueba código perfil',
    },
  },

  // ----- correcting, always what the technician says
  {
    changes: true,
    spec: {
      name: 'poner_valor',
      title: 'Poner un valor',
      description: `Pone en un campo del documento abierto el valor que dicta el técnico (las fechas como dd/mm/aaaa; el sexo H, M o U). ${DICTATED} ${SHORT}`,
      inputSchema: { type: 'object', properties: { campo: CAMPO, valor: { type: 'string', description: 'El valor, tal como lo dicta el técnico; vacío para dejarlo vacío.' } }, required: ['campo', 'valor'] },
      searchHint: 'poner valor campo corregir',
    },
  },
  {
    changes: true,
    spec: {
      name: 'elegir_fuente',
      title: 'Elegir la fuente',
      description: `Resuelve un campo, sobre todo un conflicto en rojo, con el valor de una de sus fuentes: lo leído en el volante o lo que dicen los registros del laboratorio (el sistema). ${DICTATED} ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: { campo: CAMPO, fuente: { type: 'string', enum: ['volante', 'registros'], description: 'volante: lo leído en el documento; registros: lo que guarda el sistema del laboratorio.' } },
        required: ['campo', 'fuente'],
      },
      searchHint: 'conflicto elegir volante sistema registros',
    },
  },
  {
    changes: true,
    spec: {
      name: 'volver_a_lo_propuesto',
      title: 'Volver a lo propuesto',
      description: `Devuelve un campo o una línea a lo que se propuso, deshaciendo los cambios y la confirmación. ${DICTATED} ${SHORT}`,
      inputSchema: { type: 'object', properties: { campo: CAMPO, linea: LINEA } },
      searchHint: 'deshacer volver propuesto',
    },
  },
  {
    changes: true,
    spec: {
      name: 'confirmar',
      title: 'Confirmar tal como se propuso',
      description: `Confirma UN campo o UNA línea en rojo o naranja tal como se propuso: lo que hace el técnico cuando lo ha comprobado. Solo el que el técnico nombre y diga que confirma («confirma el número de petición»), uno cada vez; nunca varios a la vez ni por tu cuenta, aunque te parezca bien. Los verdes no necesitan confirmación: los cubre la aprobación. ${DICTATED} ${SHORT}`,
      inputSchema: { type: 'object', properties: { campo: CAMPO, linea: LINEA } },
      searchHint: 'confirmar campo línea propuesto',
    },
  },
  {
    changes: true,
    spec: {
      name: 'cambiar_codigos',
      title: 'Cambiar los códigos de una línea',
      description: `Cambia los códigos del laboratorio de una línea de pruebas: poner (los sustituye todos), añadir o quitar. Los códigos se comprueban en el catálogo; un perfil (PF02) pone sus códigos. Busca antes con buscar_en_catalogo si el técnico nombra la prueba en vez del código, y si hay dudas entre candidatos, pregúntale. ${DICTATED} ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: {
          linea: LINEA,
          poner: { type: 'array', items: { type: 'string' }, description: 'Los códigos que deja la línea, en lugar de los que tenga.' },
          anadir: { type: 'array', items: { type: 'string' }, description: 'Códigos que añadir.' },
          quitar: { type: 'array', items: { type: 'string' }, description: 'Códigos que quitar.' },
        },
        required: ['linea'],
      },
      searchHint: 'cambiar códigos línea poner quitar añadir catálogo',
    },
  },

  // ----- showing
  {
    changes: false,
    spec: {
      name: 'resaltar',
      title: 'Resaltar en el panel',
      description: `Resalta en el panel un campo o una línea («enséñame la fecha»): pasa a su página, dibuja su caja en el volante y enseña su detalle; con ampliar, también su recorte ampliado. Sin campo ni línea, quita el resaltado; con pagina, pasa a esa página. No cambia nada. ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: { campo: CAMPO, linea: LINEA, ampliar: { type: 'boolean', description: 'Enseñar también el recorte ampliado.' }, pagina: { type: 'integer', minimum: 1, description: 'Pasar a esta página.' } },
      },
      isReadOnly: true,
      searchHint: 'enséñame resaltar mostrar campo línea página',
    },
  },
]

export const TOOL_NAMES = TOOLS.map(t => t.spec.name)

// ---------------------------------------------------------------- what each tool does

async function ver_lotes($: $, ctx: Ctx, _input: Input): Promise<Answer> {
    await ensureSession($, ctx)
    const screen = await read($, screenAtom)
    if (screen.docId) await leaveDoc($, ctx)
    const batches = await loadBatches($, ctx)
    if (batches.length === 0) return { text: 'No hay ningún lote todavía. Puedo crear uno con documentos de la demo: dime cuántos y cómo (manuscritos, en catalán, al azar) y qué modelo los lee.' }
    const lines = batches.map((b, n) => {
      const parts = Object.entries(b.states)
        .filter(([, c]) => c > 0)
        .map(([s, c]) => `${c} ${STATES[s] ?? s}`)
      return `${n + 1}. «${b.name}», ${plural(b.documents, 'documento')} que lee ${providerName(b.provider)}: ${parts.join(', ')}.`
    })
    return { text: `${plural(batches.length, 'lote')}, el más reciente primero:\n${lines.join('\n')}` }
}

async function crear_lote($: $, ctx: Ctx, input: Input): Promise<Answer> {
    await ensureSession($, ctx)
    const provider = providerOf(input.modelo)
    const { documents } = await ctx.app.bundled(provider)
    const want = {
      cantidad: num(input.cantidad) ?? 5,
      manuscritos: typeof input.manuscritos === 'boolean' ? input.manuscritos : undefined,
      idioma: input.idioma === 'es' || input.idioma === 'ca' ? input.idioma : undefined,
      escaneados: typeof input.escaneados === 'boolean' ? input.escaneados : undefined,
      paginas_max: num(input.paginas_max) ?? undefined,
      plantilla: str(input.plantilla) || undefined,
      al_azar: input.al_azar === true,
      nombres: Array.isArray(input.nombres) ? input.nombres.map(String) : undefined,
    }
    const picked: BundledInfo[] = pickBundled(documents, want)
    if (picked.length === 0) return { text: 'Ningún documento de la demo cumple eso. Prueba con menos condiciones.' }
    const words = [
      `${picked.length}`,
      want.al_azar ? 'al azar' : '',
      want.manuscritos === true ? 'manuscritos' : want.manuscritos === false ? 'sin manuscritos' : '',
      want.idioma === 'ca' ? 'en catalán' : want.idioma === 'es' ? 'en castellano' : '',
      want.escaneados === true ? 'escaneados' : want.escaneados === false ? 'digitales' : '',
    ].filter(Boolean)
    const name = str(input.nombre) || `${words.join(' ')} · ${provider === 'local' ? 'Qwen' : 'Gemini'}`
    const batch = await createBatch($, ctx, 'claude', provider, name, picked.map(d => d.name))
    // The reading is simulated: wait for it, a few seconds, showing its progress in the panel.
    let reading = await poll($, ctx)
    for (let i = 0; i < 20 && reading; i++) {
      await $.clock.sleep(1500)
      reading = await poll($, ctx)
    }
    const detail = await showBatch($, ctx, batch.id)
    const ready = detail.documents.filter(d => d.state === 'awaiting_verification').length
    const short = picked.length < documents.length && want.cantidad > picked.length ? ` Solo había ${picked.length} que cumplieran eso.` : ''
    return {
      text:
        `Creado el lote «${batch.name}»: ${plural(picked.length, 'documento')}, que lee ${providerName(provider)}.${short} ` +
        (reading ? `Aún se están leyendo; el panel enseña el avance. ` : `Ya están leídos: ${ready} por verificar.\n`) +
        detail.documents.map(docLine).join('\n'),
    }
}

async function abrir_lote($: $, ctx: Ctx, input: Input): Promise<Answer> {
    await ensureSession($, ctx)
    const batches = await loadBatches($, ctx)
    if (batches.length === 0) return { text: 'No hay ningún lote. ¿Creo uno?' }
    const said = str(input.lote)
    const n = num(said)
    const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    const batch = !said
      ? batches[0]
      : n !== null
        ? batches[n - 1]
        : (batches.find(b => b.id === said) ?? batches.find(b => fold(b.name).includes(fold(said))))
    if (!batch) return { text: `No encuentro el lote «${said}». Hay ${plural(batches.length, 'lote')}.` }
    const detail = await showBatch($, ctx, batch.id)
    return { text: `Lote «${detail.batch.name}», que lee ${providerName(detail.batch.provider)}:\n${detail.documents.map(docLine).join('\n')}` }
}

async function ir_a_documento($: $, ctx: Ctx, input: Input): Promise<Answer> {
    await ensureSession($, ctx)
    const screen = await read($, screenAtom)
    let batchId = screen.batchId
    if (!batchId) {
      const batches = await loadBatches($, ctx)
      if (batches.length === 0) return { text: 'No hay ningún lote. ¿Creo uno?' }
      batchId = batches[0]!.id
    }
    const detail = await ctx.app.batch(batchId)
    const docs = detail.documents
    const here = docs.findIndex(d => d.id === screen.docId)
    const tech = await ctx.app.technicianId()
    const openable = (s: string) => s !== 'queued' && s !== 'extracting' && s !== 'failed'
    const free = (d: (typeof docs)[number]) => d.state === 'awaiting_verification' || (d.state === 'in_verification' && (d.lockedBy === tech || d.lockedBy === null))
    let target: (typeof docs)[number] | undefined
    const a = str(input.a) || (num(input.posicion) !== null ? 'posicion' : 'siguiente_pendiente')
    if (a === 'posicion') target = docs.find(d => d.position === num(input.posicion))
    else if (a === 'siguiente') target = docs.slice(here + 1).find(d => openable(d.state))
    else if (a === 'anterior') target = here > 0 ? docs.slice(0, here).reverse().find(d => openable(d.state)) : undefined
    else {
      const order = here >= 0 ? [...docs.slice(here + 1), ...docs.slice(0, here + 1)] : docs
      target = order.find(free) ?? order.find(d => d.state === 'in_verification' && d.id !== screen.docId)
    }
    if (!target) {
      const reading = docs.filter(d => !openable(d.state)).length
      return { text: a === 'siguiente_pendiente' ? `No queda ningún documento por verificar en «${detail.batch.name}»${reading ? `; ${reading} aún se están leyendo o fallaron` : ''}.` : 'No hay documento en esa dirección.' }
    }
    if (!openable(target.state)) return { text: `El ${target.position} está ${STATES[target.state]}: aún no se puede abrir.` }
    const doc = await openDoc($, ctx, target.id, input.tomar_el_relevo === true)
    const { draft, items } = await working($, ctx)
    const fields = items.filter(i => i.kind === 'field')
    const tests = items.filter(i => i.kind === 'test')
    const pending = pendingOf(doc.view, ctx.specs, draft)
    const red = items.filter(i => lightOf(i) === 'red').map(labelOf)
    return {
      text:
        `Abierto el ${target.position} de ${docs.length}, ${target.fileName.replace(/\.pdf$/, '')}${doc.view.proposal.prediction.pages.length > 1 ? `, ${doc.view.proposal.prediction.pages.length} páginas` : ''}. ` +
        `Campos: ${lightsText(counts(fields, lightOf))}. Pruebas: ${plural(tests.length, 'línea')}, ${lightsText(counts(tests, lightOf))}. ` +
        (red.length ? `En rojo: ${red.join('; ')}. ` : 'Nada en rojo. ') +
        (doc.readOnly ? `Es de solo lectura: ${doc.readOnly}.` : `Lo tienes tú; quedan ${plural(pending.length, 'cosa')} por resolver.`),
    }
}

async function dejar_para_luego($: $, ctx: Ctx, _input: Input): Promise<Answer> {
    const { doc, draft } = await working($, ctx)
    const worked = draft.touched.length + draft.confirmed.length + Object.keys(draft.links).length
    await showBatch($, ctx, doc.view.document.batchId)
    return { text: `Dejado para luego ${doc.view.document.fileName.replace(/\.pdf$/, '')}${worked ? `; se descartan ${plural(worked, 'cambio')} sin aprobar` : ''}.` }
}

async function resumen_documento($: $, ctx: Ctx, _input: Input): Promise<Answer> {
    const { doc, items } = await working($, ctx)
    const fields = items.filter((i): i is Extract<Item, { kind: 'field' }> => i.kind === 'field')
    const tests = items.filter((i): i is Extract<Item, { kind: 'test' }> => i.kind === 'test')
    const byLight = (light: string) => fields.filter(f => f.fused.state === light)
    const reasonGroups = (list: typeof fields) => {
      const groups = new Map<string, string[]>()
      for (const f of list) groups.set(f.fused.reason, [...(groups.get(f.fused.reason) ?? []), f.spec.label_es])
      return [...groups].map(([r, names]) => `${names.join(', ')} (${(REASONS[r] ?? r).toLowerCase()})`).join('; ')
    }
    const parts = [`${doc.view.document.fileName.replace(/\.pdf$/, '')}.`]
    for (const light of ['red', 'orange'] as const) {
      const list = byLight(light)
      if (list.length) parts.push(`Campos en ${LIGHTS[light]}: ${reasonGroups(list)}.`)
    }
    parts.push(`${plural(byLight('green').length, 'campo')} en verde${byLight('grey').length ? ` y ${byLight('grey').length} en gris, vacíos y opcionales` : ''}.`)
    const links = (['patient', 'physician', 'insurer'] as RecordKind[]).map(k => {
      const l = doc.view.proposal.fused.links[k]
      return `${KINDS[k]} ${l.status === 'linked' ? 'enlazado' : l.status === 'candidate' ? 'con un candidato sin confirmar' : l.status === 'ambiguous' ? 'ambiguo' : 'sin registro'}`
    })
    parts.push(`Registros: ${links.join(', ')}.`)
    const redLines = tests.filter(t => t.line.mapping.state === 'red')
    const orangeLines = tests.filter(t => t.line.mapping.state === 'orange')
    parts.push(`Pruebas: ${plural(tests.length, 'línea')}, ${lightsText(counts(tests, lightOf))}.`)
    if (redLines.length) parts.push(`En rojo: ${redLines.map(t => `la ${t.index + 1}, «${t.line.text}» (${server(t.line.mapping.reason)})`).join('; ')}.`)
    if (orangeLines.length) parts.push(`En naranja: ${orangeLines.map(t => `la ${t.index + 1}, «${t.line.text}»`).join('; ')}.`)
    return { text: parts.join(' ') }
}

async function que_queda($: $, ctx: Ctx, _input: Input): Promise<Answer> {
    const { doc, draft } = await working($, ctx)
    if (doc.readOnly) return { text: `Este documento es de solo lectura: ${doc.readOnly}.` }
    const left = pendingOf(doc.view, ctx.specs, draft)
    if (left.length === 0) return { text: 'No queda nada por resolver. Aprobar es cosa tuya: cuando quieras, pulsa Aprobar en el panel.' }
    return { text: `${left.length === 1 ? 'Queda una cosa' : `Quedan ${left.length} cosas`}:\n${left.map(p => `- ${p.label}: ${p.why}.`).join('\n')}` }
}

async function detalle_campo($: $, ctx: Ctx, input: Input): Promise<Answer> {
    const { item, label } = await itemOf($, ctx, input)
    if (!item || item.kind !== 'field') return { text: `«${label}» no es un campo del documento.` }
    const { doc, draft } = await working($, ctx)
    await focusItem($, ctx, item.key)
    return { text: `${label}, en ${LIGHTS[item.fused.state]}. ${explainField(item, doc.view, draft).join(' ')}` }
}

async function explicar_linea($: $, ctx: Ctx, input: Input): Promise<Answer> {
    const { item, addedKey, label } = await itemOf($, ctx, input)
    const { doc, draft } = await working($, ctx)
    if (addedKey) {
      const a = draft.added.find(x => x.key === addedKey)!
      return { text: `${label}: la añadió el técnico, no se leyó. Códigos: ${a.codes.length ? codesText(a.codes, draft.names) : 'ninguno todavía'}.` }
    }
    if (!item || item.kind !== 'test') return { text: 'Eso no es una línea de pruebas.' }
    await focusItem($, ctx, item.key)
    const others = item.line.mapping.candidates.slice(0, 4).map(candidateText)
    return { text: `${label}. ${explainLine(item, doc.view, draft).join(' ')}${others.length ? ` Candidatos del catálogo: ${others.join('; ')}.` : ''}` }
}

async function buscar_en_catalogo($: $, ctx: Ctx, input: Input): Promise<Answer> {
    const texto = str(input.texto)
    if (!texto) return { text: 'Dime qué buscar.' }
    await ensureSession($, ctx)
    const r = await ctx.app.catalog(texto)
    if (r.results.length === 0) return { text: `Nada en el catálogo para «${texto}».` }
    return { text: `En el catálogo, para «${texto}»:\n${r.results.slice(0, 6).map(c => `- ${candidateText(c)}`).join('\n')}` }
}

async function poner_valor($: $, ctx: Ctx, input: Input): Promise<Answer> {
    await writable($, ctx)
    const { item, label } = await itemOf($, ctx, input)
    if (!item || item.kind !== 'field') return { text: `«${label}» no es un campo.` }
    const valor = typeof input.valor === 'string' ? input.valor.trim() : String(input.valor ?? '').trim()
    const { draft } = await working($, ctx)
    const before = draft.values[item.key] ?? ''
    await change($, ctx, 'claude', item.key, d => setValue(d, item.key, valor), `${label}: «${valor}»${before ? ` (antes «${before}»)` : ''}.`)
    const form = inForm(item.spec, valor) ? '' : ' Ojo: no tiene la forma del campo, así no se podrá aprobar.'
    return { text: `Puesto ${label}: «${valor || 'vacío'}».${form}` }
}

async function elegir_fuente($: $, ctx: Ctx, input: Input): Promise<Answer> {
    await writable($, ctx)
    const { item, label } = await itemOf($, ctx, input)
    if (!item || item.kind !== 'field') return { text: `«${label}» no es un campo.` }
    const fromDoc = str(input.fuente) !== 'registros'
    const source = fromDoc ? item.fused.ai : item.fused.lis
    if (!source) return { text: `${label} no tiene valor ${fromDoc ? 'leído en el volante' : 'en los registros'}.` }
    await change($, ctx, 'claude', item.key, d => setValue(d, item.key, source.value), `${label}: «${source.value}», ${fromDoc ? 'el del volante' : 'el de los registros'}.`)
    const form = inForm(item.spec, source.value) ? '' : ' Ojo: tal cual no tiene la forma del campo; habrá que escribirlo bien.'
    return { text: `${label}: puesto «${source.value}», ${fromDoc ? 'el del volante' : 'el de los registros'}.${form}` }
}

async function volver_a_lo_propuesto($: $, ctx: Ctx, input: Input): Promise<Answer> {
    await writable($, ctx)
    const { item, addedKey, label } = await itemOf($, ctx, input)
    if (addedKey || !item) return { text: 'Una línea añadida a mano no tiene propuesta: se puede quitar con descartar_linea.' }
    await change($, ctx, 'claude', item.key, d => restore(d, item), `${label}: vuelto a lo propuesto.`)
    const what = item.kind === 'field' ? `«${item.fused.value ?? 'vacío'}»` : item.line.mapping.codes?.join(', ') || 'sin códigos'
    return { text: `${label}: vuelto a lo propuesto, ${what}.` }
}

async function confirmar($: $, ctx: Ctx, input: Input): Promise<Answer> {
    const { draft } = await writable($, ctx)
    const { item, label } = await itemOf($, ctx, input)
    if (!item) return { text: 'Una línea añadida no se confirma: basta con que tenga códigos.' }
    const check = checkOf(item, draft)
    if (draft.confirmed.includes(item.key)) return { text: `${label}: ya lo habías confirmado.` }
    if (!check.confirmable) {
      const light = lightOf(item)
      const why =
        light === 'green' || light === 'grey'
          ? `está en ${LIGHTS[light]}: no necesita confirmación`
          : check.why ?? 'ya no está como se propuso: el cambio basta'
      return { text: `No hace falta, o no se puede, confirmar ${label}: ${why}.` }
    }
    const value = item.kind === 'field' ? `«${item.fused.value}»` : codesText(item.line.mapping.codes ?? [], draft.names)
    await change($, ctx, 'claude', item.key, d => confirm(d, item.key), `${label}: confirmado tal como se propuso, ${value}.`)
    return { text: `${label}: confirmado tal como se propuso, ${value}.` }
}

async function cambiar_codigos($: $, ctx: Ctx, input: Input): Promise<Answer> {
    const { draft } = await writable($, ctx)
    const { item, addedKey, label } = await itemOf($, ctx, input)
    const key = addedKey ?? item?.key
    if (!key || (item && item.kind !== 'test')) return { text: 'Dime una línea de pruebas.' }
    const current = addedKey ? (draft.added.find(a => a.key === addedKey)?.codes ?? []) : (draft.chosen[key] ?? [])
    if (current === null) return { text: `${label} está descartada: primero hay que recuperarla.` }
    const poner = strings(input.poner)
    const anadir = strings(input.anadir)
    const quitar = strings(input.quitar)
    if (!poner.length && !anadir.length && !quitar.length) return { text: 'Dime qué códigos poner, añadir o quitar.' }
    const checked = await catalogCodes(ctx, [...poner, ...anadir])
    if (checked.unknown.length) return { text: `No están en el catálogo: ${checked.unknown.join(', ')}. No he cambiado nada.` }
    const put = poner.length ? (await catalogCodes(ctx, poner)).codes : current
    const add = anadir.length ? (await catalogCodes(ctx, anadir)).codes : []
    const codes = [...new Set([...put, ...add])].filter(c => !quitar.includes(c))
    if (codesKey(codes) === codesKey(current)) return { text: `${label} ya tenía esos códigos: ${codesText(codes, { ...draft.names, ...checked.names })}.` }
    await change(
      $, ctx,
      'claude',
      key,
      d => setCodes({ ...d, names: { ...d.names, ...checked.names } }, key, codes),
      `${label}: códigos ${codes.length ? codesText(codes, { ...draft.names, ...checked.names }) : 'ninguno'} (antes ${current.length ? current.join(', ') : 'ninguno'}).`,
    )
    return { text: `${label}: ${codes.length ? `ahora ${codesText(codes, { ...draft.names, ...checked.names })}` : 'sin códigos; así no se podrá aprobar'}.` }
}

async function resaltar($: $, ctx: Ctx, input: Input): Promise<Answer> {
    await working($, ctx)
    if (input.campo === undefined && input.linea === undefined) {
      const page = num(input.pagina)
      if (page !== null) {
        const to = await turnPage($, ctx, page)
        return { text: `En el panel, la página ${to}.` }
      }
      await focusItem($, ctx, null)
      return { text: 'Quitado el resaltado.' }
    }
    const { item, addedKey, label } = await itemOf($, ctx, input)
    if (addedKey || !item) return { text: `${label} se añadió a mano: no está en el volante.` }
    await focusItem($, ctx, item.key, input.ampliar === true)
    if (!item.place) return { text: `${label}: resaltado en el panel, pero no tiene caja en el volante${item.kind === 'field' && !item.fused.ai ? ': no se leyó' : ''}.` }
    return { text: `${label}: resaltado en el panel, página ${item.place.page}${input.ampliar === true ? ', con su recorte ampliado' : ''}${item.place.exact ? '' : ' (caja aproximada)'}.` }
}

/** The tool the model called, by name. Each is a function of its own, so the engine follows `$` into it. */
export async function runTool($: $, ctx: Ctx, name: string, input: Input): Promise<Answer> {
  try {
    switch (name) {
      case 'ver_lotes':
        return await ver_lotes($, ctx, input)
      case 'crear_lote':
        return await crear_lote($, ctx, input)
      case 'abrir_lote':
        return await abrir_lote($, ctx, input)
      case 'ir_a_documento':
        return await ir_a_documento($, ctx, input)
      case 'dejar_para_luego':
        return await dejar_para_luego($, ctx, input)
      case 'resumen_documento':
        return await resumen_documento($, ctx, input)
      case 'que_queda':
        return await que_queda($, ctx, input)
      case 'detalle_campo':
        return await detalle_campo($, ctx, input)
      case 'explicar_linea':
        return await explicar_linea($, ctx, input)
      case 'buscar_en_catalogo':
        return await buscar_en_catalogo($, ctx, input)
      case 'poner_valor':
        return await poner_valor($, ctx, input)
      case 'elegir_fuente':
        return await elegir_fuente($, ctx, input)
      case 'volver_a_lo_propuesto':
        return await volver_a_lo_propuesto($, ctx, input)
      case 'confirmar':
        return await confirmar($, ctx, input)
      case 'cambiar_codigos':
        return await cambiar_codigos($, ctx, input)
      case 'resaltar':
        return await resaltar($, ctx, input)
      default:
        return { text: `No conozco la herramienta ${name}.` }
    }
  } catch (e) {
    return { text: `No se pudo: ${server((e as Error).message)}.` }
  }
}
