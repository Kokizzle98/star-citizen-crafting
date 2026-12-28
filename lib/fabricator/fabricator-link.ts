import type { FabricatorCatalog } from './fabricator-catalog'

/** Where one blueprint sits in the workspace. `blueprint` is its index in the catalog. */
export type FabricatorPlace = {
  familyKey: string
  variantKey: string
  slot: FabricatorCatalog['families'][number]['variants'][number]['components'][number]['slot']
  blueprint: number
}

/** The place of exactly this blueprint; null when no product of the catalog has it. */
export function placeOfBlueprint(catalog: Pick<FabricatorCatalog, 'families'>, blueprint: number): FabricatorPlace | null {
  for (const family of catalog.families) {
    for (const variant of family.variants) {
      const component = variant.components.find((candidate) => candidate.blueprints.includes(blueprint))
      if (component) return { familyKey: family.key, variantKey: variant.variantKey, slot: component.slot, blueprint }
    }
  }
  return null
}
