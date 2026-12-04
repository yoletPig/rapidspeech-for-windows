/**
 * Clipboard replacement that can be undone: snapshot first, write, and put the snapshot
 * back later only if nothing else touched the clipboard in the meantime.
 */
import type { ClipboardSnapshot } from '../native/win32.js'

/** The slice of Electron's clipboard module used here; injectable for tests. */
export interface ClipboardWriter {
  /** Replaces the clipboard content with plain text. */
  writeText(text: string): Promise<void> | void
}

/** The platform calls the clipboard sequence needs. */
export interface ClipboardPlatform {
  snapshotClipboard(): ClipboardSnapshot | undefined
  restoreClipboard(snapshot: ClipboardSnapshot): boolean
  clipboardSequenceNumber(): number
}

/** One clipboard replacement, with the means to undo it. */
export interface ClipboardReplacement {
  /** Sequence number right after the write. */
  readonly sequence: number
  /** Whether a snapshot exists that could be put back. */
  readonly restorable: boolean
  /** Put the snapshot back when the clipboard still shows this write; false whenever it was left alone. */
  restoreIfUntouched(): boolean
}

export interface ReplaceOptions {
  /** Take a snapshot first so the previous content can come back. */
  readonly restore: boolean
  /** Receives the reason when the snapshot could not be taken. */
  readonly warn?: ((message: string) => void) | undefined
}

/**
 * Replace the clipboard content with `text`.
 * @param text - text to place on the clipboard.
 * @param platform - snapshot, restore, and sequence number calls.
 * @param clipboard - clipboard writer.
 * @param options - whether to snapshot for a later restore.
 * @returns the replacement handle.
 * @throws whatever the clipboard writer throws; the clipboard is then left as it was found.
 */
export async function replaceClipboardText(
  text: string, platform: ClipboardPlatform, clipboard: ClipboardWriter, options: ReplaceOptions,
): Promise<ClipboardReplacement> {
  // The snapshot must precede the write: once the text lands, the previous content is gone.
  const snapshot = options.restore ? platform.snapshotClipboard() : undefined
  if (options.restore && snapshot === undefined) {
    options.warn?.('The clipboard could not be opened for a snapshot; its previous content will not be restored')
  }
  await clipboard.writeText(text)
  const sequence = platform.clipboardSequenceNumber()
  return {
    sequence,
    restorable: snapshot !== undefined,
    restoreIfUntouched: () => snapshot !== undefined
      && platform.clipboardSequenceNumber() === sequence
      && platform.restoreClipboard(snapshot),
  }
}
