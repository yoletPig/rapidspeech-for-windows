/** Clipboard write with a selection-based fallback for sessions that deny the Clipboard API. */

/**
 * Copy text to the clipboard.
 * @param text - text to place on the clipboard.
 * @returns true when either the Clipboard API or the legacy fallback succeeded.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // The permission handler may deny `clipboard-sanitized-write`; fall through.
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '0'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    area.remove()
  }
  return copied
}
