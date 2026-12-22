import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

// The write boundary itself is tested in inventory-write-boundary.test.mjs.
const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const [action, view, messages] = await Promise.all([
  read('app/vector/inventory/actions.ts'),
  read('components/inventory/InventoryView.tsx'),
  read('lib/inventory/inventory-error-messages.ts'),
])
const calls = []
const paths = []
let result
globalThis.__deleteTest = {
  deleteAction: async input => { calls.push(input); return result },
  revalidate: (...path) => paths.push(path),
}
const javascript = ts.transpileModule(action.replace(/^import [\s\S]*? from '[^']*'$/gm, ''), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const { submitInventoryLotDelete } = await import(`data:text/javascript;base64,${Buffer.from(`
  const deleteInventoryLot = globalThis.__deleteTest.deleteAction;
  const revalidatePath = globalThis.__deleteTest.revalidate;
  ${javascript}
`).toString('base64')}`)

test('action forwards only lot, revision and operation and revalidates only success', async () => {
  const data = new FormData()
  for (const [key, value] of Object.entries({ inventoryId: '00012', revision: '4', operation: 'op', user_id: 'untrusted' })) data.set(key, value)
  result = { ok: true, code: 'LOT_DELETED' }
  assert.deepEqual(await submitInventoryLotDelete(data), result)
  assert.deepEqual(calls, [{ inventoryId: '00012', revision: '4', operation: 'op' }])
  assert.deepEqual(paths, [['/vector', 'layout']])
  result = { ok: false, code: 'LOT_NOT_FOUND' }
  assert.deepEqual(await submitInventoryLotDelete(data), result)
  assert.equal(paths.length, 1)
  data.delete('inventoryId')
  await submitInventoryLotDelete(data)
  assert.equal(calls[2].inventoryId, '')
})

test('UI gates ownership, confirmation, mutual exclusion, announcements and pending', () => {
  assert.match(view, /const canDelete = own && row\.own/)
  assert.match(view, /editing\.deletingLotId === row\.inventory_id && canDelete/)
  assert.match(view, /Lot #\{row\.inventory_id\} \(\{row\.material\}\) löschen\?/)
  assert.match(view, /onClick=\{\(\) => editing\.startDelete\(row\.inventory_id\)\}/)
  assert.match(view, /onClick=\{\(\) => editing\.confirmDelete\(row\)\}/)
  assert.match(view, /start: \(id\) => \{[^}]*setDeletingLotId\(null\)/)
  assert.match(view, /startDelete: \(id\) => \{[^}]*setEditingLotId\(null\)/)
  assert.match(view, /if \(pending \|\| refreshing \|\| changePending\.current\) return/)
  assert.match(view, /disabled=\{editing\.pending\} onClick=\{editing\.cancelDelete\}/)
  assert.match(view, /INVENTORY_ERROR_MESSAGES\[error\]/)
  assert.match(view, /INVENTORY_SUCCESS_MESSAGES\[success\]/)
  assert.match(view, /setSuccess\(result\.code\)[\s\S]*?router\.refresh\(\)/)
  assert.doesNotMatch(view, /window\.(?:confirm|alert)/)
  assert.match(messages, /LOT_DELETED: 'Lot wurde aus dem Inventar gelöscht\.'/)
})

test('delete confirmation labels controls and manages focus only on open and cancel', () => {
  assert.match(view, /role="group" aria-labelledby=\{`delete-question-\$\{row\.inventory_id\}`\}/)
  assert.match(view, /<p id=\{`delete-question-\$\{row\.inventory_id\}`\}>Lot #\{row\.inventory_id\} \(\{row\.material\}\) löschen\? \{quantity\}, Qualität \{row\.quality\}, \{row\.location_name\}<\/p>/)
  assert.match(view, /ref=\{editing\.deleteCancelRef\} aria-describedby=\{`delete-question-\$\{row\.inventory_id\}`\}/)
  assert.match(view, /<button type="button" aria-describedby=\{`delete-question-\$\{row\.inventory_id\}`\} disabled=\{editing\.pending\} onClick=\{\(\) => editing\.confirmDelete\(row\)\}/)
  assert.match(view, /useEffect\(\(\) => \{\s*if \(deletingLotId !== null\) \{\s*deleteCancelRef\.current\?\.focus\(\)/)
  assert.match(view, /deleteTriggerRefs\.current\.get\(restoreDeleteFocusId\.current\)\?\.focus\(\)/)
  assert.match(view, /restoreDeleteFocusId\.current = null[\s\S]*?\}, \[deletingLotId\]\)/)
  assert.match(view, /if \(element\) editing\.deleteTriggerRefs\.current\.set\(row\.inventory_id, element\)/)
  assert.match(view, /cancelDelete: \(\) => \{ restoreDeleteFocusId\.current = deletingLotId; setDeletingLotId\(null\)/)
  const successBranch = view.match(/if \(result\.ok\) \{([\s\S]*?)\} else setError/)[1]
  assert.doesNotMatch(successBranch, /restoreDeleteFocusId|\.focus\(/)
  assert.doesNotMatch(view, /autoFocus|setTimeout|(?:window\.)?(?:confirm|alert)\s*\(/)
})
