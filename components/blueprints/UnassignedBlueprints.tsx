'use client'

import { useState } from 'react'
import { useFormStatus } from 'react-dom'
import { assignBlueprints } from '@/app/vector/blueprints/actions'

type Entry = { id: string; name: string }

function ConfirmButtons({ count, onCancel }: { count: number; onCancel: () => void }) {
  const { pending } = useFormStatus()
  return (
    <p className="blueprint-assign__actions">
      {count > 0 && <button type="submit" disabled={pending}>{pending ? 'Ordnet zu…' : 'Zuordnung bestätigen'}</button>}
      <button type="button" disabled={pending} onClick={onCancel}>Abbrechen</button>
    </p>
  )
}

// Assigns entries without a player on purpose: choose, preview, confirm. The
// revision is the one of the page, so a list that is no longer current is
// refused by the database instead of being applied.
export function UnassignedBlueprints({ entries, players, operation, revision }: {
  entries: Entry[]
  players: { id: string; handle: string; recorded: string[] }[]
  operation: string
  revision: number
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set())
  const [playerId, setPlayerId] = useState('')
  const [preview, setPreview] = useState(false)
  const player = players.find((candidate) => candidate.id === playerId)
  const selected = entries.filter((entry) => chosen.has(entry.id))
  const recorded = new Set(player?.recorded)
  const moving = selected.filter((entry) => !recorded.has(entry.id))
  const staying = selected.filter((entry) => recorded.has(entry.id))

  function toggle(id: string) {
    const next = new Set(chosen)
    if (!next.delete(id)) next.add(id)
    setChosen(next)
  }

  if (preview && player) {
    return (
      <form action={assignBlueprints} className="blueprint-assign" aria-label="Vorschau der Zuordnung">
        <h2>Vorschau: Zuordnung zu {player.handle}</h2>
        <input type="hidden" name="operation" value={operation} />
        <input type="hidden" name="revision" value={revision} />
        <input type="hidden" name="player" value={player.id} />
        {moving.map((entry) => <input key={entry.id} type="hidden" name="blueprint" value={entry.id} />)}
        {moving.length > 0 && <>
          <p>Diese Blueprints gehören danach {player.handle}:</p>
          <ul>{moving.map((entry) => <li key={entry.id}>{entry.name}</li>)}</ul>
          <p>
            Macht {player.handle} in einer Crew mit, sehen die Player dort diese Blueprints. Zurück zu „Nicht zugeordnet“
            oder zu einem anderen Player lassen sie sich nicht verschieben.
          </p>
        </>}
        {staying.length > 0 && <>
          <p>Für diese hat {player.handle} schon einen Eintrag. Sie bleiben unter „Nicht zugeordnet“:</p>
          <ul>{staying.map((entry) => <li key={entry.id}>{entry.name}</li>)}</ul>
        </>}
        <ConfirmButtons count={moving.length} onCancel={() => setPreview(false)} />
      </form>
    )
  }

  return (
    <form className="blueprint-assign" aria-label="Nicht zugeordnete Blueprints"
      onSubmit={(event) => { event.preventDefault(); setPreview(true) }}>
      <h2>Nicht zugeordnet</h2>
      <p>
        Diese Blueprints gehören dir, aber noch keinem Player. Keine Crew sieht sie, und VECTOR ordnet sie nie von selbst zu.
      </p>
      <fieldset>
        <legend>Blueprints auswählen</legend>
        <button type="button" onClick={() => setChosen(new Set(chosen.size === entries.length ? [] : entries.map((entry) => entry.id)))}>
          {chosen.size === entries.length ? 'Auswahl aufheben' : 'Alle auswählen'}
        </button>
        <ul className="blueprint-assign__list">
          {entries.map((entry) => (
            <li key={entry.id}>
              <label><input type="checkbox" checked={chosen.has(entry.id)} onChange={() => toggle(entry.id)} /> {entry.name}</label>
            </li>
          ))}
        </ul>
      </fieldset>
      <label htmlFor="blueprint-assign-player">Player</label>
      <select id="blueprint-assign-player" required value={playerId} onChange={(event) => setPlayerId(event.target.value)}>
        <option value="">Bitte wählen</option>
        {players.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.handle}</option>)}
      </select>
      <button type="submit" disabled={selected.length === 0 || !player}>Vorschau anzeigen</button>
    </form>
  )
}
