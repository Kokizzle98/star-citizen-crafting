import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const read = path => readFile(new URL(`../lib/inventory/${path}.ts`, import.meta.url), 'utf8')
const files = ['inventory-quantity', 'inventory-lot-validation', 'inventory-update', 'inventory-rpc',
  'inventory-write', 'inventory-update-write', 'inventory-delete-write']

/** The real write boundary with a fake database client and fake LIVE units. */
export async function loadWriteBoundary(mocks) {
  const name = `__inventoryBoundary${Math.random().toString(36).slice(2)}`
  globalThis[name] = mocks
  const source = (await Promise.all(files.map(read))).join('\n').replace(/\uFEFF/g, '')
    .replace(/^import '[^']*'\s*$/gm, '').replace(/^import [\s\S]*? from '[^']*'\s*$/gm, '')
  const javascript = ts.transpileModule(
    `const { createSupabaseServerClient, getLiveMaterialUnits } = globalThis.${name};\n${source}`,
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)
}
