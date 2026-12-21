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

import type { BundledInfo, Candidate, Provider, RecordKind, RecordView } from '../types'
import {
  change,
  createBatch,
  ensureSession,
  focusItem,
  leaveDoc,
  loadBatches,
  markOf,
  openDoc,
  poll,
  realPassword,
  relink,
  showBatch,
  turnPage,
  working,
  writable,
  type Ctx,
} from './actions'
import { AppError } from './app'
import { cropPicture, plainPage } from './images'
import {
  addedKey,
  addLine,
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
  linkText,
  pendingOf,
  pickBundled,
  plural,
  realOf,
  REASONS,
  removeAdded,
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

const SHORT =
  'Responde al técnico en frases cortas, que se puedan leer en voz alta. Los números, documentos y códigos, dilos cifra a cifra («2 0 2 6», «S E 6 3 9 8»), nunca como cantidades.'

/** A list as it is said: «a, b y c». */
const spoken = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`)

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

const TIPO = {
  type: 'string',
  enum: ['paciente', 'medico', 'mutua'],
  description: 'Qué registro: el paciente, el médico o la mutua.',
}
const KIND_OF: Record<string, RecordKind> = { paciente: 'patient', medico: 'physician', médico: 'physician', mutua: 'insurer' }
const kindOf = (v: unknown): RecordKind => {
  const k = KIND_OF[str(v).toLowerCase()]
  if (!k) throw new Error('di si es el paciente, el médico o la mutua')
  return k
}
const ARTICLE: Record<RecordKind, string> = { patient: 'el paciente', physician: 'el médico', insurer: 'la mutua' }

/** Records the chat has seen in a search: an id named later is one of these, or of the document's. */
const seenRecords = new Map<string, RecordView>()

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
      description: `Crea un lote con documentos sintéticos de la demo, elegidos por lo que dicen sus datos de referencia: si tienen campos manuscritos, el idioma del volante (es o ca), si están escaneados, cuántas páginas, la plantilla; en orden o al azar. «Cinco manuscritos en catalán» es cantidad 5, manuscritos true, idioma ca. «Tres al azar» es cantidad 3, al_azar true. O, con volante_real, un lote con el volante real y solo con él: «crea un lote con el volante real», «el volante de verdad», «el real». Es el único documento real que el panel abre, anonimizado y enviado para enseñarlo; lo lee Gemini. El modelo que lee es Gemini o Qwen (el modelo local): en la demo sus lecturas están grabadas y se reproducen. Espera a que se lean (unos segundos) y abre el lote en el panel. ${DICTATED} ${SHORT}`,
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
          volante_real: { type: 'boolean', description: 'true: un lote con el volante real y solo con él (cantidad 1, modelo gemini); ninguna otra condición cuenta.' },
        },
        required: ['cantidad', 'modelo'],
      },
      searchHint: 'crear lote documentos manuscritos catalán azar gemini qwen volante real',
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
      description: `Resalta en el panel un campo o una línea («enséñame la fecha»): pasa a su página, dibuja su caja en el volante y enseña su detalle con su recorte ampliado. Sin campo ni línea, quita el resaltado; con pagina, pasa a esa página. No cambia nada. ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: { campo: CAMPO, linea: LINEA, pagina: { type: 'integer', minimum: 1, description: 'Pasar a esta página.' } },
      },
      isReadOnly: true,
      searchHint: 'enséñame resaltar mostrar campo línea página',
    },
  },
  // ----- phase 2: the document as an image, the records, the lines
  {
    changes: false,
    spec: {
      name: 'ver_volante',
      title: 'Ver el volante',
      description: `Te enseña a ti (Claude) el volante como imagen, para leerlo tú: la página entera, o el recorte ampliado de un campo o una línea. Úsala cuando el técnico pregunte qué pone en el volante («¿qué pone en la fecha?», «léeme la línea 13»), o para comprobar una lectura dudosa. Lo que veas es una segunda opinión: compáralo con lo propuesto y díselo al técnico; nunca cambies un valor por lo que veas sin que él lo dicte. En el panel resalta lo mismo. ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: { campo: CAMPO, linea: LINEA, pagina: { type: 'integer', minimum: 1, description: 'La página entera; sin campo, línea ni página, la que enseña el panel.' } },
      },
      isReadOnly: true,
      searchHint: 'ver volante imagen página recorte leer qué pone',
    },
  },
  {
    changes: false,
    spec: {
      name: 'vinculaciones',
      title: 'Las vinculaciones',
      description: `Con qué registros del laboratorio está vinculado el documento abierto: el paciente, el médico y la mutua; si están enlazados, son un candidato sin confirmar, ambiguos (con sus candidatos) o sin registro, y por qué. ${SHORT}`,
      inputSchema: { type: 'object', properties: {} },
      isReadOnly: true,
      searchHint: 'vinculaciones paciente médico mutua registro enlazado candidatos',
    },
  },
  {
    changes: false,
    spec: {
      name: 'buscar_en_lis',
      title: 'Buscar en los registros',
      description: `Busca en los registros del laboratorio (el LIS) pacientes, médicos o mutuas por nombre o número (DNI, colegiado), para vincular el documento a mano. No cambia nada. ${SHORT}`,
      inputSchema: { type: 'object', properties: { tipo: TIPO, texto: { type: 'string', description: 'El nombre o el número que buscar.' } }, required: ['tipo', 'texto'] },
      isReadOnly: true,
      searchHint: 'buscar registros LIS paciente médico mutua DNI colegiado',
    },
  },
  {
    changes: true,
    spec: {
      name: 'elegir_registro',
      title: 'Elegir el registro',
      description: `Vincula el documento abierto a un registro del laboratorio (paciente, médico o mutua): el que el técnico diga, por su código (P00056, de buscar_en_lis o de vinculaciones) o por un nombre que encuentre uno solo; ninguno, si es nuevo; o vuelve a lo encontrado. La propuesta se recalcula con ese registro: dice qué campos cambian. ${DICTATED} ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: {
          tipo: TIPO,
          registro: { type: 'string', description: 'El código del registro, o su nombre o número.' },
          ninguno: { type: 'boolean', description: 'true: no hay registro, es nuevo.' },
          como_se_encontro: { type: 'boolean', description: 'true: deshacer la elección, volver a lo que se encontró.' },
        },
        required: ['tipo'],
      },
      searchHint: 'vincular enlazar elegir registro paciente médico mutua ninguno nuevo',
    },
  },
  {
    changes: true,
    spec: {
      name: 'descartar_linea',
      title: 'Descartar una línea',
      description: `Descarta una línea de pruebas que no es una prueba (una nota, un diagnóstico, una línea repetida), o, con recuperar, la vuelve a tener en cuenta con lo propuesto. Una línea añadida a mano se quita. ${DICTATED} ${SHORT}`,
      inputSchema: { type: 'object', properties: { linea: LINEA, recuperar: { type: 'boolean', description: 'true: recuperar una línea descartada.' } }, required: ['linea'] },
      searchHint: 'descartar quitar línea no es una prueba recuperar',
    },
  },
  {
    changes: true,
    spec: {
      name: 'anadir_prueba',
      title: 'Añadir una prueba',
      description: `Añade una prueba que la lectura no recogió, con su texto y sus códigos del laboratorio, comprobados en el catálogo (busca antes con buscar_en_catalogo si el técnico la nombra). ${DICTATED} ${SHORT}`,
      inputSchema: {
        type: 'object',
        properties: {
          texto: { type: 'string', description: 'La prueba como está escrita en el volante, o como la dice el técnico.' },
          codigos: { type: 'array', items: { type: 'string' }, description: 'Sus códigos del catálogo, o el de un perfil.' },
        },
        required: ['texto', 'codigos'],
      },
      searchHint: 'añadir prueba falta línea nueva códigos',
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
    if (input.volante_real === true) return await crear_lote_real($, ctx, input)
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
    const short = picked.length < documents.length && want.cantidad > picked.length ? ` Solo había ${picked.length} que cumplieran eso.` : ''
    return { text: await created($, ctx, batch, provider, short) }
}

/** A batch just created, once read: the reading is simulated, a few seconds, its progress in the panel. */
async function created($: $, ctx: Ctx, batch: { id: string; name: string }, provider: Provider, note = ''): Promise<string> {
    let reading = await poll($, ctx)
    for (let i = 0; i < 20 && reading; i++) {
      await $.clock.sleep(1500)
      reading = await poll($, ctx)
    }
    const detail = await showBatch($, ctx, batch.id)
    const ready = detail.documents.filter(d => d.state === 'awaiting_verification').length
    return (
      `Creado el lote «${batch.name}»: ${plural(detail.documents.length, 'documento')}, que lee ${providerName(provider)}.${note} ` +
      (reading ? `Aún se están leyendo; el panel enseña el avance. ` : `Ya ${detail.documents.length === 1 ? 'está leído' : 'están leídos'}: ${ready} por verificar.\n`) +
      detail.documents.map(docLine).join('\n')
    )
}

/**
 * The real volante, alone (docs/claude-panel.md, "Data"). The app serves it as a private set of
 * that one document; the panel unlocks the set for its sandbox with the password of the local
 * configuration, never said in the chat, and makes the batch only when the set offers that one
 * document and nothing else: any other set, a real one among them, is refused.
 */
async function crear_lote_real($: $, ctx: Ctx, input: Input): Promise<Answer> {
    if (providerOf(input.modelo) === 'local') return { text: 'Del volante real solo está grabada la lectura de Gemini. ¿Lo creo con Gemini?' }
    const START = 'Arranca la app con la configuración del volante real (web-volante-real, en docs/claude-panel.md).'
    let offered = await ctx.app.bundled('gemini')
    if (!offered.privateSet) return { text: `La app no tiene el volante real. ${START}` }
    if (!offered.privateSet.unlocked) {
      const password = await realPassword($)
      if (!password) return { text: `No encuentro la contraseña del volante real en la configuración local. ${START}` }
      try {
        await ctx.app.unlockPrivate(password)
      } catch (e) {
        if (e instanceof AppError && e.status === 403) return { text: `La contraseña de la configuración local no es la de la app. ${START}` }
        if (e instanceof AppError && e.status === 429) return { text: 'La app no admite más intentos por ahora: prueba dentro de un cuarto de hora.' }
        throw e
      }
      offered = await ctx.app.bundled('gemini')
    }
    const real = realOf(offered.private)
    if (!real) {
      const n = offered.private?.length ?? 0
      return { text: `La app ofrece ${plural(n, 'documento real', 'documentos reales')}: el panel solo abre el volante real, y solo cuando es el único. No he creado nada. ${START}` }
    }
    const batch = await createBatch($, ctx, 'claude', 'gemini', str(input.nombre) || 'Volante real · Gemini', [], [real.name])
    return { text: await created($, ctx, batch, 'gemini') }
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
    // Said aloud: what needs a decision first, each with why; then the orange ones, named in a row.
    const plain = (p: (typeof left)[number]) => p.light === 'orange' && /^está en naranja: /.test(p.why)
    const first = left.filter(p => !plain(p))
    const fields = left.filter(p => plain(p) && p.key.startsWith('f:')).map(p => p.label.charAt(0).toLowerCase() + p.label.slice(1))
    const lines = left.filter(p => plain(p) && !p.key.startsWith('f:')).map(p => p.label.replace(/^línea /, 'la '))
    const parts = [`${left.length === 1 ? 'Queda una cosa' : `Quedan ${left.length} cosas`}.`]
    if (first.length) parts.push(`${first.length === 1 ? 'La que pide decisión' : 'Las que piden decisión'}: ${first.map(p => `${p.label}, ${p.why}`).join('; ')}.`)
    if (fields.length) parts.push(`En naranja, para confirmar o cambiar, ${plural(fields.length, 'campo')}: ${spoken(fields)}.`)
    if (lines.length) parts.push(`${fields.length ? 'Y ' : 'En naranja, '}${plural(lines.length, 'línea')}: ${spoken(lines)}.`)
    return { text: parts.join(' ') }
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
    await focusItem($, ctx, item.key)
    if (!item.place) return { text: `${label}: resaltado en el panel, pero no tiene caja en el volante${item.kind === 'field' && !item.fused.ai ? ': no se leyó' : ''}.` }
    return { text: `${label}: resaltado en el panel, página ${item.place.page}, con su recorte ampliado${item.place.exact ? '' : ' (caja aproximada)'}.` }
}

async function ver_volante($: $, ctx: Ctx, input: Input): Promise<Answer> {
  const { doc, draft } = await working($, ctx)
  const id = doc.view.document.id
  const pages = doc.view.proposal.prediction.pages.length || 1
  if (input.campo !== undefined || input.linea !== undefined) {
    const { item, addedKey: added, label } = await itemOf($, ctx, input)
    if (added || !item) return { text: `${label} se añadió a mano: no está en el volante.` }
    const mark = markOf(item)
    if (!mark || !item.place) return { text: `${label} no tiene caja en el volante${item.kind === 'field' && !item.fused.ai ? ': no se leyó' : ''}. Pide la página entera.` }
    await focusItem($, ctx, item.key)
    const crop = await cropPicture($, ctx.app, id, item.place.page, mark)
    const proposed =
      item.kind === 'field'
        ? `Seleccionado: ${draft.values[item.key] ? `«${draft.values[item.key]}»` : 'nada'}`
        : `Códigos: ${draft.chosen[item.key] === null ? 'descartada' : codesText(draft.chosen[item.key] ?? [], draft.names) || 'ninguno'}`
    return {
      text: `${label}, página ${item.place.page}${item.place.exact ? '' : ', con margen: la caja es aproximada'}. Leído: «${item.kind === 'field' ? (item.fused.ai?.value ?? '') : item.line.text}». ${proposed}. Lo que veas es una segunda opinión: díselo al técnico y espera.`,
      images: [crop.png],
    }
  }
  const screen = await read($, screenAtom)
  const to = await turnPage($, ctx, num(input.pagina) ?? screen.page)
  const page = await plainPage($, ctx.app, id, to)
  return { text: `Página ${to} de ${pages} de ${doc.view.document.fileName.replace(/\.pdf$/, '')}. Lo que veas es una segunda opinión: díselo al técnico y espera.`, images: [page.png] }
}

async function vinculaciones($: $, ctx: Ctx, _input: Input): Promise<Answer> {
  const { doc, draft } = await working($, ctx)
  for (const r of Object.values(doc.view.records)) seenRecords.set(r.id, r)
  const kinds: RecordKind[] = ['patient', 'physician', 'insurer']
  return { text: kinds.map(k => linkText(doc.view, k, draft.links[k], doc.view.records)).join('\n') }
}

async function buscar_en_lis($: $, ctx: Ctx, input: Input): Promise<Answer> {
  const kind = kindOf(input.tipo)
  const texto = str(input.texto)
  if (!texto) return { text: '¿Qué busco? Un nombre o un número.' }
  await ensureSession($, ctx)
  const { results } = await ctx.app.searchRecords(kind, texto)
  for (const r of results) seenRecords.set(r.id, r)
  if (results.length === 0) return { text: `En los registros no hay ${KINDS[kind] === 'mutua' ? 'ninguna mutua' : `ningún ${KINDS[kind]}`} para «${texto}».` }
  return {
    text: `En los registros, para «${texto}»:\n${results
      .slice(0, 8)
      .map(r => `- ${r.id}, ${r.title} (${server(r.detail)})`)
      .join('\n')}${results.length > 8 ? `\nY ${results.length - 8} más: afina la búsqueda.` : ''}`,
  }
}

async function elegir_registro($: $, ctx: Ctx, input: Input): Promise<Answer> {
  const { doc, draft, items } = await writable($, ctx)
  const kind = kindOf(input.tipo)
  const what = cap(ARTICLE[kind])
  let id: string | null | undefined
  let said: string
  if (input.como_se_encontro === true) {
    if (draft.links[kind] === undefined) return { text: `${what} ya está como se encontró.` }
    id = undefined
    said = `${what}: vuelto a lo que se encontró.`
  } else if (input.ninguno === true) {
    id = null
    said = `${what}: sin registro, es nuevo.`
  } else {
    const want = str(input.registro)
    if (!want) return { text: `¿Con qué registro? Dime su código o su nombre, o «ninguno» si es nuevo.` }
    let record = doc.view.records[want] ?? seenRecords.get(want) ?? seenRecords.get(want.toUpperCase())
    if (!record || record.kind !== kind) {
      const { results } = await ctx.app.searchRecords(kind, want)
      for (const r of results) seenRecords.set(r.id, r)
      if (results.length === 0) return { text: `No encuentro ${ARTICLE[kind]} «${want}» en los registros. No he cambiado nada.` }
      if (results.length > 1) return { text: `Hay ${results.length} para «${want}»: ${results.slice(0, 5).map(r => `${r.id}, ${r.title}`).join('; ')}. ¿Cuál?` }
      record = results[0]!
    }
    id = record.id
    said = `${what}: enlazado con ${record.title} (${record.id}).`
  }
  const before = new Map(items.filter(i => i.kind === 'field').map(i => [i.key, draft.values[i.key] ?? '']))
  await relink($, ctx, 'claude', kind, id, said)
  const after = await working($, ctx)
  const changed = after.items.filter(i => i.kind === 'field' && (after.draft.values[i.key] ?? '') !== before.get(i.key)).map(i => labelOf(i))
  return { text: `${said} ${changed.length ? `Cambian: ${changed.join(', ')}.` : 'No cambia ningún campo.'}` }
}

async function descartar_linea($: $, ctx: Ctx, input: Input): Promise<Answer> {
  const { draft } = await writable($, ctx)
  const { item, addedKey: added, label } = await itemOf($, ctx, input)
  if (added) {
    if (input.recuperar === true) return { text: `${label} se añadió a mano: si la quitaste, añádela de nuevo.` }
    await change($, ctx, 'claude', added, d => removeAdded(d, added), `${label}: quitada.`)
    return { text: `${label}: quitada.` }
  }
  if (!item || item.kind !== 'test') return { text: 'Solo se descartan líneas de pruebas: dime su número.' }
  const dropped = draft.chosen[item.key] === null
  if (input.recuperar === true) {
    if (!dropped) return { text: `${label} no estaba descartada.` }
    await change($, ctx, 'claude', item.key, d => restore(d, item), `${label}: recuperada, con lo propuesto.`)
    return { text: `${label}: recuperada, con lo propuesto.` }
  }
  if (dropped) return { text: `${label} ya estaba descartada.` }
  await change($, ctx, 'claude', item.key, d => setCodes(d, item.key, null), `${label}: descartada, no es una prueba.`)
  return { text: `${label}: descartada. No irá en la petición.` }
}

async function anadir_prueba($: $, ctx: Ctx, input: Input): Promise<Answer> {
  const { draft, items } = await writable($, ctx)
  const texto = str(input.texto)
  const wanted = strings(input.codigos)
  if (!texto) return { text: '¿Qué prueba añado? Dime cómo se llama.' }
  if (!wanted.length) return { text: `¿Con qué códigos? Puedo buscar «${texto}» en el catálogo.` }
  const checked = await catalogCodes(ctx, wanted)
  if (checked.unknown.length) return { text: `No están en el catálogo: ${checked.unknown.join(', ')}. No he añadido nada.` }
  const key = addedKey(draft)
  const number = items.filter(i => i.kind === 'test').length + draft.added.length + 1
  const codes = codesText(checked.codes, { ...draft.names, ...checked.names })
  await change($, ctx, 'claude', key, d => addLine({ ...d, names: { ...d.names, ...checked.names } }, texto, checked.codes, key), `Línea ${number} añadida a mano: «${texto}», ${codes}.`)
  return { text: `Añadida la línea ${number}: «${texto}», ${codes}.` }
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
      case 'ver_volante':
        return await ver_volante($, ctx, input)
      case 'vinculaciones':
        return await vinculaciones($, ctx, input)
      case 'buscar_en_lis':
        return await buscar_en_lis($, ctx, input)
      case 'elegir_registro':
        return await elegir_registro($, ctx, input)
      case 'descartar_linea':
        return await descartar_linea($, ctx, input)
      case 'anadir_prueba':
        return await anadir_prueba($, ctx, input)
      default:
        return { text: `No conozco la herramienta ${name}.` }
    }
  } catch (e) {
    return { text: `No se pudo: ${server((e as Error).message)}.` }
  }
}
