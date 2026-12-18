/**
 * The document as pictures: a page as the app renders it (GET /api/documents/:id/pages/:n,
 * a PNG at 130 dpi), with the box of the item being talked about drawn on it, and the crop of
 * that box, magnified. The mod has no image library: ImageMagick does the drawing and the
 * cutting, through `$.process.run`. Without it the page is shown as it is, and a crop is the
 * whole page, said in its note.
 */
import type { EngineInterface } from 'claude-code'

import type { BBox, Light, Picture } from '../types'
import type { App } from './app'

type $ = EngineInterface

// The engine's runtime has these (ES2026); the compiler's library does not know them yet.
const fromBase64 = (b64: string): Uint8Array => (Uint8Array as unknown as { fromBase64(s: string): Uint8Array }).fromBase64(b64)
const toBase64 = (bytes: Uint8Array): string => (bytes as unknown as { toBase64(): string }).toBase64()

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** A PNG's size, from its header; null when the bytes are no PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || PNG.some((b, i) => bytes[i] !== b)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/** Pages already fetched, by document and page: they never change. Lost at a reload, fetched again. */
const pages = new Map<string, string>()

async function fetchPage($: $, app: App, doc: string, page: number): Promise<string> {
  const key = `${doc}/${page}`
  const cached = pages.get(key)
  if (cached) return cached
  const url = app.pageUrl(doc, page)
  const headers = await app.headers()
  let b64: string | null = null
  try {
    const feed = $.http.stream(url, { headers, timeoutMs: 60_000 }, { as: 'bytes' })
    const parts: Uint8Array[] = []
    for await (const chunk of feed) {
      parts.push('base64' in chunk && typeof chunk.base64 === 'string' ? fromBase64(chunk.base64) : new TextEncoder().encode(String((chunk as { text?: string }).text ?? '')))
    }
    const res = await feed.result
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) {
      bytes.set(p, at)
      at += p.length
    }
    if (res.ok && pngSize(bytes)) b64 = toBase64(bytes)
  } catch {
    b64 = null
  }
  // A hook of another plugin on the network may hand the body on as text, which no PNG
  // survives: curl fetches it then.
  if (!b64) {
    const args = Object.entries(headers).flatMap(([k, v]) => ['-H', `${k}: ${v}`])
    const r = await $.process.run(['bash', '-c', 'curl -fsS "$@" | base64 -w0', '_', ...args, url], { timeoutMs: 60_000 })
    if (r.exitCode !== 0 || !r.stdout) throw new Error(`no se pudo traer la página ${page}`)
    b64 = r.stdout.trim()
  }
  pages.set(key, b64)
  if (pages.size > 24) pages.delete(pages.keys().next().value as string)
  return b64
}

let magick: string | null | undefined

/** ImageMagick's command: `magick` (7) or `convert` (6); null when neither is installed. */
async function magickBin($: $): Promise<string | null> {
  if (magick !== undefined) return magick
  for (const bin of ['magick', 'convert']) {
    const r = await $.process.run(['bash', '-c', 'command -v "$0" >/dev/null && "$0" -version >/dev/null', bin], { timeoutMs: 10_000 }).catch(() => null)
    if (r?.exitCode === 0) return (magick = bin)
  }
  return (magick = null)
}

async function convert($: $, png: string, args: string[]): Promise<string | null> {
  const bin = await magickBin($)
  if (!bin) return null
  const r = await $.process.run(['bash', '-c', 'base64 -d | "$0" png:- "$@" png:- | base64 -w0', bin, ...args], { stdin: png, timeoutMs: 30_000 })
  return r.exitCode === 0 && r.stdout ? r.stdout.trim() : null
}

const STROKE: Record<Light, string> = { green: '#059669', orange: '#d97706', red: '#dc2626', grey: '#64748b' }

const sizeOf = (png: string) => pngSize(fromBase64(png.slice(0, 64))) ?? { width: 1, height: 1 }

/** A box in pixels, with some room around it, within the page. */
function pixels(bbox: BBox, size: { width: number; height: number }, room: number) {
  const x0 = Math.max(0, Math.floor(bbox.x0 * size.width - room))
  const y0 = Math.max(0, Math.floor(bbox.y0 * size.height - room))
  const x1 = Math.min(size.width - 1, Math.ceil(bbox.x1 * size.width + room))
  const y1 = Math.min(size.height - 1, Math.ceil(bbox.y1 * size.height + room))
  return { x0, y0, x1, y1 }
}

export type Mark = { bbox: BBox; light: Light; exact: boolean; label: string }

/** A page, with the box of the item in view drawn on it when there is one. */
export async function pagePicture($: $, app: App, doc: string, page: number, mark: Mark | null): Promise<Picture> {
  const png = await fetchPage($, app, doc, page)
  const size = sizeOf(png)
  const key = `${doc}/${page}/${mark ? JSON.stringify(mark.bbox) : '-'}`
  if (!mark) return { key, png, ...size, note: `Página ${page}` }
  const p = pixels(mark.bbox, size, 5)
  const dash = mark.exact ? '' : 'stroke-dasharray 14 8 '
  const drawn = await convert($, png, ['-fill', 'none', '-stroke', STROKE[mark.light], '-strokewidth', '4', '-draw', `${dash}rectangle ${p.x0},${p.y0} ${p.x1},${p.y1}`])
  return drawn
    ? { key, png: drawn, ...size, note: `Página ${page}: ${mark.label}${mark.exact ? '' : ' (caja aproximada)'}` }
    : { key, png, ...size, note: `Página ${page}: ${mark.label} (sin ImageMagick no se dibuja la caja)` }
}

/** The part of the page around a box, magnified: what the lens of the web screen shows. */
export async function cropPicture($: $, app: App, doc: string, page: number, mark: Mark): Promise<Picture> {
  const png = await fetchPage($, app, doc, page)
  const size = sizeOf(png)
  const boxHeight = (mark.bbox.y1 - mark.bbox.y0) * size.height
  const room = Math.round(Math.max(14, boxHeight * 1.2) + (mark.exact ? 0 : 20))
  const p = pixels(mark.bbox, size, room)
  const width = p.x1 - p.x0
  const height = p.y1 - p.y0
  const scale = Math.max(1, Math.min(3, 900 / Math.max(1, width)))
  const key = `crop/${doc}/${page}/${JSON.stringify(mark.bbox)}`
  const cut = await convert($, png, ['-crop', `${width}x${height}+${p.x0}+${p.y0}`, '+repage', '-resize', `${Math.round(scale * 100)}%`])
  return cut
    ? { key, png: cut, width: Math.round(width * scale), height: Math.round(height * scale), note: `${mark.label}, página ${page}, ampliado${mark.exact ? '' : ' (caja aproximada, con margen)'}` }
    : { key, png, ...size, note: `${mark.label}: sin ImageMagick no se puede recortar, es la página ${page} entera` }
}

/** The page as it is, for Claude to read whole. */
export async function plainPage($: $, app: App, doc: string, page: number): Promise<Picture> {
  const png = await fetchPage($, app, doc, page)
  return { key: `${doc}/${page}/-`, png, ...sizeOf(png), note: `Página ${page}` }
}
