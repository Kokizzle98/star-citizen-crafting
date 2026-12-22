/** Lots of one player; `null` when they could not be counted. */
export type RemovalLots = { total: number; shared: number } | null

/**
 * Shown before a player is removed: what happens to that player's inventory.
 * The lots stay stored, but only their number is shown afterwards. They go to
 * nobody, and VECTOR does not promise to bring them back.
 */
export function removalInventoryText(lots: RemovalLots): string {
  const after = 'VECTOR bucht sie auf keinen anderen Player um und verspricht keine Wiederherstellung.'
  if (lots === null) {
    return `Der Umfang konnte gerade nicht geladen werden. Alle Lots dieses Players bleiben gespeichert, werden aber ausgeblendet. Du siehst danach nur noch ihre Anzahl. ${after}`
  }
  if (lots.total === 0) return 'Es ist leer.'
  const shared = lots.shared === 0 ? '' : ` Den Crews ${lots.shared === 1 ? 'fehlt dann ein geteiltes Lot' : `fehlen dann ${lots.shared} geteilte Lots`}.`
  return lots.total === 1
    ? `Ein Lot bleibt gespeichert, wird aber ausgeblendet. Du siehst danach nur noch die Anzahl.${shared} VECTOR bucht es auf keinen anderen Player um und verspricht keine Wiederherstellung.`
    : `${lots.total} Lots bleiben gespeichert, werden aber ausgeblendet. Du siehst danach nur noch ihre Anzahl.${shared} ${after}`
}
