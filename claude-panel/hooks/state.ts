/**
 * What the panel and the chat share: the session's state (types/index.d.ts declares each
 * value). A tool writes it and the panel redraws at once; a press in the panel writes it and
 * the next tool reads it. Each value is shaped: a change of its form declines what an older
 * version of the mod stored, which outlives a reload.
 *
 * Each file that reads or writes a value declares it itself, with `atom` from 'claude-code':
 * the engine reads a module's state by scanning each file, and it follows an atom only within
 * the file that made it. Every declaration of one value must carry the same key, initial value
 * and shape tag; these are they:
 *
 *   session  null          session-1     the technician and the sandbox
 *   batches  []            batches-1     the batches, with their progress
 *   batch    null          batch-1       the batch on screen
 *   doc      null          doc-1         the document open: its proposal and lock
 *   draft    null          draft-1       the technician's work on it
 *   screen   EMPTY_SCREEN  screen-1      what the panel shows
 *   logs     {}            logs-1        the change log, by document
 *   picture  null          picture-1     the page image, with its box
 *   crop     null          crop-1        the magnified crop
 *   open     false         open-1        whether the panel is open
 */
import type { Screen } from '../types'

export const EMPTY_SCREEN: Screen = {
  batchId: null,
  docId: null,
  page: 1,
  focus: null,
  showPage: false,
  showAll: false,
  confirm: null,
  rejecting: false,
  rejectReason: 'illegible',
  rejectNote: '',
  notice: null,
  touched: [],
  busy: null,
}
