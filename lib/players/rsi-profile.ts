// Reads one public RSI "Citizen Dossier" for the profile check: one anonymous
// request to a fixed address, no redirect, no cookies, no script, no retry.
// Everything unexpected ends as "unreadable" and never as a confirmation.
// Nothing of the page is logged or stored; only SHA-256 values of code-shaped
// lines leave this module.

import { createHash } from 'node:crypto'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'

export const RSI_CITIZEN_BASE = 'https://robertsspaceindustries.com/en/citizens/'
const TIMEOUT_MS = 12_000
const MAX_BYTES = 512_000
const HANDLE = /^[A-Za-z0-9_-]{3,30}$/
const CODE_LINE = /^VECTOR-[0-9A-F]{32}$/

export type RsiProfileReading =
  | { outcome: 'PROFILE'; handle: string; lineHashes: string[] }
  | { outcome: 'UNREADABLE' }
  | { outcome: 'BLOCKED' }

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element
const isElement = (node: Node): node is Element => 'tagName' in node

function elements(root: Node, test: (element: Element) => boolean, found: Element[] = []): Element[] {
  if (isElement(root) && test(root)) found.push(root)
  // The content of <template> is inert and not visible; parse5 keeps it apart.
  if ('childNodes' in root) for (const child of root.childNodes) elements(child, test, found)
  return found
}

const attribute = (element: Element, name: string) => element.attrs.find((a) => a.name === name)?.value
const hasClass = (element: Element, name: string) => (attribute(element, 'class') ?? '').split(/\s+/).includes(name)

/** Text of a field with <br> as line break, or null when it holds any other element. */
function plainText(element: Element): string | null {
  let text = ''
  for (const child of element.childNodes) {
    if (child.nodeName === '#text') text += (child as DefaultTreeAdapterTypes.TextNode).value
    else if (child.nodeName === 'br') text += '\n'
    else if (child.nodeName !== '#comment') return null
  }
  return text
}

/** Value element right after the only label with this text. */
function labelledValue(root: Node, label: string, valueTag: string): Element | null {
  const labels = elements(root, (e) => e.tagName === 'span' && hasClass(e, 'label') && plainText(e)?.trim() === label)
  if (labels.length !== 1) return null
  const siblings = (labels[0].parentNode?.childNodes ?? []).filter(isElement)
  const value = siblings[siblings.indexOf(labels[0]) + 1]
  return value?.tagName === valueTag && hasClass(value, 'value') ? value : null
}

export function readRsiProfile(html: string, expectedHandle: string): RsiProfileReading {
  const unreadable = { outcome: 'UNREADABLE' } as const
  const document = parse(html)

  const canonical = elements(document, (e) => e.tagName === 'link' && attribute(e, 'rel') === 'canonical')
  const nameField = labelledValue(document, 'Handle name', 'strong')
  const handle = nameField && plainText(nameField)?.trim()
  if (canonical.length !== 1 || !handle || !HANDLE.test(handle) ||
    attribute(canonical[0], 'href') !== RSI_CITIZEN_BASE + handle) return unreadable
  if (handle.toLowerCase() !== expectedHandle.toLowerCase()) return { outcome: 'PROFILE', handle, lineHashes: [] }

  // RSI leaves the field out when the biography is empty; that is "no code".
  // Any other deviation is a changed layout.
  const bios = elements(document, (e) => e.tagName === 'div' && hasClass(e, 'entry') && hasClass(e, 'bio'))
  if (bios.length === 0 && elements(document, (e) => hasClass(e, 'bio')).length === 0 &&
    labelledValue(document, 'Bio', 'div') === null) return { outcome: 'PROFILE', handle, lineHashes: [] }
  const bio = bios.length === 1 ? labelledValue(bios[0], 'Bio', 'div') : null
  const text = bio && plainText(bio)
  if (text === null) return unreadable
  const lines = text.split(/\r\n|\r|\n/).map((line) => line.trim())
  return {
    outcome: 'PROFILE',
    handle,
    lineHashes: lines.filter((line) => CODE_LINE.test(line))
      .map((line) => createHash('sha256').update(line).digest('hex')),
  }
}

export async function fetchRsiProfile(handle: string, request: typeof fetch = fetch): Promise<RsiProfileReading> {
  if (!HANDLE.test(handle)) return { outcome: 'UNREADABLE' }
  try {
    const response = await request(RSI_CITIZEN_BASE + handle, {
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      headers: { accept: 'text/html', 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 403 || response.status === 429) return { outcome: 'BLOCKED' }
    // No such profile: an answer without a name, so it can never match.
    if (response.status === 404) return { outcome: 'PROFILE', handle: '', lineHashes: [] }
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.status !== 200 || type !== 'text/html' || !response.body) {
      await response.body?.cancel()
      return { outcome: 'UNREADABLE' }
    }
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) {
        await reader.cancel()
        return { outcome: 'UNREADABLE' }
      }
      chunks.push(value)
    }
    return readRsiProfile(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), handle)
  } catch {
    // Time limit, connection or encoding. The reason is deliberately not logged
    // together with a name.
    return { outcome: 'UNREADABLE' }
  }
}
