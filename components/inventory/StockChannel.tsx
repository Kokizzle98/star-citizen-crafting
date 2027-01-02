// The stock of a player has no dataset channel of its own: it is what the player
// holds in LIVE. The pages say so, so that a PTU view can never pass for it
// (INVENTORY_UX section 14).
export function StockChannel() {
  return <p className="inventory-stock-channel">
    <strong>LIVE-Bestand.</strong> Material von Testservern (PTU) gehört nicht hierher und zählt nirgends mit.
  </p>
}
