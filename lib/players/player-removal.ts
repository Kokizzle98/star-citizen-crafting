/** Lots of one player; `null` when they could not be counted. */
export type RemovalLots = { total: number; shared: number } | null

/**
 * Shown before a player is removed: what happens to that player's inventory.
 * Hidden lots go to nobody, and VECTOR does not promise to bring them back.
 */
export function removalInventoryText(lots: RemovalLots): string {
  const after = 'Sie gehen an keinen anderen deiner Player, und VECTOR verspricht keine Wiederherstellung.'
  if (lots === null) {
    return `Der Umfang konnte gerade nicht geladen werden. Alle Lots dieses Players werden ausgeblendet, auch für dich. ${after}`
  }
  if (lots.total === 0) return 'Es ist leer.'
  const shared = lots.shared === 0 ? '' : ` Den Crews ${lots.shared === 1 ? 'fehlt dann ein geteiltes Lot' : `fehlen dann ${lots.shared} geteilte Lots`}.`
  return lots.total === 1
    ? `Ein Lot wird ausgeblendet, auch für dich.${shared} Es geht an keinen anderen deiner Player, und VECTOR verspricht keine Wiederherstellung.`
    : `${lots.total} Lots werden ausgeblendet, auch für dich.${shared} ${after}`
}
