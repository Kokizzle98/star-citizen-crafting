// The one recommendation of the overview. Pure: facts in, one step out, so the
// order can be tested without a page. It only names a step. Nothing here
// saves, joins, books or changes the player or the crew.

import type { OwnPlayer } from '../players/player-view'
import type { PausedDraft } from '../inventory/lot-drafts'
import type { Find } from './finds'

export type StepAction =
  | { label: string; href: string }
  /** Shows another own player, like the choice in the header. */
  | { label: string; player: string; path?: string }
  /** Puts the focus on the choice of the player in the header. */
  | { label: string; focus: 'player' }

export type Step = {
  kind: 'draft' | 'blocked' | 'game' | 'find' | 'task' | 'start'
  /** Same key: the same recommendation, however often the facts are read. */
  key: string
  tag: string
  title: string
  body: string
  why: string
  action: StepAction
  /** Finds this step is about; opening or hiding it settles them. */
  finds?: Find[]
  /** Player whose waiting entries the step names, so they are not named twice. */
  draftOf?: string
}

export type StepFacts = {
  /** null: the players could not be read. */
  players: readonly OwnPlayer[] | null
  /** Player on screen; null while none is chosen. */
  view: string | null
  /** Unsaved entries of this tab, of all players. */
  drafts: readonly PausedDraft[]
  /** Player in the game by a valid signal; null without one. Never guessed. */
  game: string | null
  /** Automatic finds of the shown player that the person has not dealt with yet, newest first. */
  finds: readonly Find[]
  /** Open crew invitations; null: could not be read. */
  invitations: number | null
  /** Active crew; `joined`: the shown player takes part. null: none, or unknown. */
  crew: { name: string; joined: boolean } | null
}

const at = (path: string, player: string, extra: Record<string, string> = {}) =>
  `${path}?${new URLSearchParams({ player, ...extra })}`

type Rule = (facts: StepFacts, shown: OwnPlayer | null) => Step | null

/** 1. Something typed could get lost, or end up with the wrong player in the person's mind. */
const draft: Rule = ({ players, view, drafts }, shown) => {
  // An entry on its way to the server needs no step; the line below the header names it.
  const open = drafts.filter((entry) => !entry.pending && players?.some((player) => player.id === entry.player))
  const first = open.find((entry) => entry.player === view) ?? open[0]
  const owner = players?.find((player) => player.id === first?.player)
  if (!first || !owner) return null
  const text = open.filter((entry) => entry.player === owner.id).map((entry) => entry.text).join(' · ')
  const own = owner.id === shown?.id
  return {
    kind: 'draft', key: `draft:${owner.id}`, tag: `Mein Inventar · ${owner.handle}`, draftOf: owner.id,
    title: own ? 'Eingabe fortsetzen' : `Entwurf für ${owner.handle} pausiert`,
    body: `${text}. Noch nicht gespeichert. Die Eingabe gehört zu ${owner.handle}. Beim Speichern prüft VECTOR die Rechte erneut.`,
    why: 'Eine begonnene Eingabe hat Vorrang. Ein Wechsel des Players ändert nie, für wen sie gilt.',
    action: { label: 'Entwurf ansehen', player: owner.id, path: '/vector/inventory' },
  }
}

/** 2. Without this nothing personal can be shown. */
const blocked: Rule = ({ players }, shown) => {
  const step = { kind: 'blocked', tag: 'Player' } as const
  if (players === null) return {
    ...step, key: 'blocked:read', title: 'Deine Player konnten nicht geladen werden',
    body: 'Das heißt nicht, dass etwas fehlt. Katalog und Rezepte bleiben erreichbar.',
    why: 'VECTOR weiß gerade nicht, wessen Daten es zeigen darf, und rät nicht.',
    action: { label: 'Erneut laden', href: '/vector' },
  }
  if (players.length === 0) return {
    ...step, key: 'blocked:none', title: 'Lege zuerst deinen Player an',
    body: 'Inventar und Blueprints gehören immer zu einem Player.',
    why: 'In deinem Konto gibt es noch keinen aktiven Player.',
    action: { label: 'Player anlegen', href: '/account/security#spielkonten' },
  }
  if (!shown) return {
    ...step, key: 'blocked:choice', title: 'Wessen Daten möchtest du sehen?',
    body: 'Wähle oben deinen Player. Die Auswahl gilt für alle Seiten.',
    why: 'Du hast mehrere Player, und in diesem Browser ist noch keiner gewählt.',
    action: { label: 'Player wählen', focus: 'player' },
  }
  return null
}

/** 3. The person looks at somebody else than the player in the game. */
const game: Rule = ({ players, game: playing }, shown) => {
  const other = players?.find((player) => player.id === playing)
  if (!shown || !other || other.id === shown.id) return null
  return {
    kind: 'game', key: `game:${other.id}:${shown.id}`, tag: 'Andere Ansicht',
    title: `Du spielst als ${other.handle}`,
    body: `Du siehst ${shown.handle}. Neue eindeutige Funde bleiben bei ${other.handle}.`,
    why: 'Vector Desktop meldet einen anderen Player im Spiel als den, den du hier ansiehst.',
    action: { label: 'Zurück zum Spiel', player: other.id },
  }
}

/** 4. The server has booked a find from the game. */
const find: Rule = ({ finds }, shown) => {
  if (!shown || finds.length === 0) return null
  const why = `Vector Desktop hat einen Fund gemeldet, und der Server hat ihn für ${shown.handle} gebucht. Blueprints, die du von Hand einträgst, erscheinen hier nicht.`
  const key = `find:${finds.map((entry) => entry.key).join()}`
  if (finds.length > 1) return {
    kind: 'find', key, tag: `Blueprints · ${shown.handle}`, finds: [...finds], why,
    title: `${finds.length} neue Blueprints`,
    body: `${finds.slice(0, 3).map((entry) => entry.name).join(', ')}${finds.length > 3 ? ' und weitere' : ''}. Automatisch für ${shown.handle} übernommen.`,
    action: { label: 'Blueprints ansehen', href: at('/vector/blueprints', shown.id) },
  }
  const [only] = finds
  return {
    kind: 'find', key, tag: `Blueprints · ${shown.handle}`, finds: [only], why, title: only.name,
    body: `Automatisch für ${shown.handle} übernommen. ${only.recipe
      ? 'Rezept und benötigte Materialien stehen im Fabricator.' : 'Ein Rezept ist im aktuellen Katalog nicht hinterlegt.'}`,
    action: only.recipe
      ? { label: 'Im Fabricator ansehen', href: at('/vector/fabricator', shown.id, { blueprint: only.guid }) }
      : { label: 'Blueprints ansehen', href: at('/vector/blueprints', shown.id) },
  }
}

/** 5. Somebody waits for an answer. The web knows no other running task. */
const task: Rule = ({ invitations }) => invitations ? {
  kind: 'task', key: 'task:invitation', tag: 'Meine Crews',
  title: invitations === 1 ? 'Du hast eine offene Einladung' : `Du hast ${invitations} offene Einladungen`,
  body: 'Du entscheidest, ob du beitrittst und mit welchem Player.',
  why: 'Eine Crew hat dich eingeladen und wartet auf deine Antwort.',
  action: { label: 'Einladung ansehen', href: '/vector/crews' },
} : null

/** Last: the normal way in. Always there, so the place is never empty. */
function start({ crew }: StepFacts, shown: OwnPlayer): Step {
  if (crew?.joined) return {
    kind: 'start', key: 'start:crew', tag: `Crew · ${crew.name}`,
    title: 'Gemeinsam verfügbare Blueprints',
    body: `Sieh nach, was ${shown.handle} besitzt und wer in der Crew helfen kann.`,
    why: `${shown.handle} macht in „${crew.name}“ mit, und nichts Dringenderes wartet.`,
    action: { label: 'Blueprints ansehen', href: at('/vector/blueprints', shown.id) },
  }
  return {
    kind: 'start', key: 'start:inventory', tag: `Persönlich · ${shown.handle}`,
    title: 'Dein Inventar',
    body: crew ? `${shown.handle} macht in „${crew.name}“ nicht mit. Deine eigenen Lots bleiben verfügbar.`
      : 'Deinen Bestand kannst du auch ohne Crew pflegen.',
    why: 'Nichts Dringenderes wartet.',
    action: { label: `Inventar von ${shown.handle} öffnen`, href: at('/vector/inventory', shown.id) },
  }
}

const ORDER: readonly Rule[] = [draft, blocked, game, find, task]

export function nextStep(facts: StepFacts): Step {
  const shown = facts.players?.find((player) => player.id === facts.view) ?? null
  for (const rule of ORDER) {
    const step = rule(facts, shown)
    if (step) return step
  }
  // `blocked` has answered every case without a shown player.
  return start(facts, shown!)
}
