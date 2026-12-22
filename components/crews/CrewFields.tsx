import { addCrewPlayer } from '@/app/vector/crews/actions'
import { SubmitButton } from '@/components/crews/CrewForm'
import { uuid7 } from '@/lib/uuid7'

export function CrewTextFields({ name, description }: { name?: string; description?: string | null }) {
  return <>
    <label htmlFor="crew-name">Name</label>
    <input id="crew-name" name="name" required minLength={3} maxLength={60} autoComplete="off" defaultValue={name} />
    <label htmlFor="crew-description">Beschreibung (optional)</label>
    <textarea id="crew-description" name="description" maxLength={500} rows={3} defaultValue={description ?? ''} />
  </>
}

export function AddPlayerForm({ id, group }: { id: string; group?: string }) {
  return <form action={addCrewPlayer} className="account-security__form">
    <input type="hidden" name="operation" value={uuid7()} />
    {group && <input type="hidden" name="group" value={group} />}
    <label htmlFor={id}>RSI-Handle</label>
    <input id={id} name="handle" required maxLength={60} autoComplete="off" />
    <SubmitButton>Player anlegen</SubmitButton>
  </form>
}
