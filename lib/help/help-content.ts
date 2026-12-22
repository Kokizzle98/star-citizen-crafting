import type { FeatureState } from './feature-state'

// German help texts as data. Nothing here may promise a function that the
// current build does not have; see feature-state.ts.

export type CrewStatus = 'active' | 'unselected' | 'none' | 'error'

export type TermId =
  | 'player' | 'crew' | 'lot' | 'private' | 'quality' | 'location'
  | 'own' | 'available' | 'unknown' | 'craftable' | 'usable'

export type Term = { title: string; text: string }

export function helpTerms(features: FeatureState): Record<TermId, Term> {
  return {
    player: {
      title: 'Player',
      text: 'Dein Spielcharakter in Star Citizen, erkennbar am RSI-Handle. Oben siehst du deinen Hauptplayer. Dein VECTOR-Name rechts oben gehört zum Konto und kann anders lauten.',
    },
    crew: {
      title: 'Aktive Crew',
      text: 'Die Crew, deren gemeinsame Daten du gerade siehst. Du kannst in mehreren Crews sein, aktiv ist immer genau eine. Beim Wechsel wird nichts verschoben.',
    },
    lot: {
      title: 'Lot',
      text: 'Ein einzelner Posten im Lager: ein Material mit Menge, Qualität und Ort. Dasselbe Material in anderer Qualität oder an einem anderen Ort ist ein eigenes Lot.',
    },
    private: {
      title: 'Privat',
      text: features.privateLots
        ? 'Ein privates Lot siehst nur du. Es ist für andere in allen Crews verborgen.'
        : 'Lots lassen sich noch nicht auf privat stellen. Zurzeit sieht die aktive Crew alle Lots ihrer Mitglieder, auch deine.',
    },
    quality: {
      title: 'Qualität',
      text: 'Ein Wert von 0 bis 1000. Die Stufennamen wie Bulk oder Prime sind eine Einteilung von VECTOR. „Ø“ ist der Durchschnitt, nach Menge gewichtet.',
    },
    location: {
      title: 'Unbekannt',
      text: 'Der Ort steht nicht sicher fest. VECTOR rät nicht. Bei deinen eigenen Lots kannst du den Ort über „Bearbeiten“ eintragen.',
    },
    own: features.playerBlueprints
      ? { title: 'Eigene', text: 'Diese Blueprints besitzt der gewählte Player selbst.' }
      : { title: 'Du', text: 'Diesen Blueprint hast du als deinen Besitz markiert.' },
    available: features.playerBlueprints
      ? { title: 'Verfügbar', text: 'Du besitzt den Blueprint nicht selbst, aber jemand anderes in deiner aktiven Crew. Der Name steht direkt dabei.' }
      : { title: 'Crew', text: 'Der Blueprint ist über deine aktive Crew verfügbar: Jemand anderes besitzt ihn. Der Name steht direkt dabei.' },
    unknown: features.playerBlueprints
      ? { title: 'Nicht vorhanden', text: 'Niemand in der aktiven Crew besitzt den Blueprint. Das zeigt VECTOR nur, wenn alle Crew-Daten vollständig geladen sind, sonst steht dort „Nicht bekannt“.' }
      : { title: 'Nicht bekannt', text: 'Es liegt kein Eintrag vor. Das heißt nicht, dass der Blueprint fehlt.' },
    craftable: {
      title: 'Herstellbarkeit',
      text: 'Der Vergleich von Rezept und Material deiner aktiven Crew. Er sagt nichts darüber, wer den Blueprint besitzt.',
    },
    usable: {
      title: 'Crew nutzbar',
      text: 'Material der Crew, das die Mindestqualität des Rezepts erreicht. Es kann an verschiedenen Orten liegen.',
    },
  }
}

export const TERM_ORDER: readonly TermId[] = [
  'player', 'crew', 'lot', 'private', 'quality', 'location', 'own', 'available', 'unknown', 'craftable', 'usable',
]

/** What a person can do next, depending on the crew state. */
export function crewStatusText(status: CrewStatus, features: FeatureState): { title: string; text: string } {
  switch (status) {
    case 'error':
      return {
        title: 'Deine Crew-Daten konnten nicht geladen werden.',
        text: 'Lade die Seite neu. Das heißt nicht, dass du in keiner Crew bist oder Bestände fehlen.',
      }
    case 'unselected':
      return {
        title: 'Du hast noch keine aktive Crew gewählt.',
        text: 'Wähle sie oben unter „Aktive Crew“ aus. Danach siehst du ihre gemeinsamen Daten.',
      }
    case 'none':
      return {
        title: 'Du bist noch in keiner Crew.',
        text: features.crewEntryHref
          ? 'Offene Einladungen findest du unter „Meine Crews“.'
          : 'Einladungen lassen sich in dieser Version noch nicht in VECTOR annehmen. Bis dahin nimmt dich der Betreiber auf. Nenne dafür deinen VECTOR-Namen, er steht rechts oben.',
      }
    default:
      return { title: '', text: '' }
  }
}

export const WITHOUT_CREW_TEXT =
  'Auch ohne Crew kannst du den Blueprint-Katalog durchsuchen, deinen Besitz markieren und im Fabricator Rezepte ansehen. Für das Inventar brauchst du zurzeit eine aktive Crew.'

export type HelpSection = { title: string; steps: string[] }

const PAGE_HELP: readonly { path: string; exact?: boolean; title: string; steps: (features: FeatureState) => string[] }[] = [
  {
    path: '/vector', exact: true, title: 'Übersicht',
    steps: () => [
      'Öffne ein Modul über seine Karte oder über die Navigation links.',
      'Der blaue Balken in der Navigation zeigt, wo du gerade bist.',
      'Oben stehen dein Player und deine aktive Crew.',
    ],
  },
  {
    path: '/vector/inventory/crew', title: 'Crew-Inventar',
    steps: () => [
      'Hier siehst du die Lots aller Mitglieder deiner aktiven Crew.',
      'Klicke auf ein Material, um die einzelnen Lots und ihre Besitzer zu sehen.',
      'Ändern kannst du nur eigene Lots. Das Stift-Symbol führt dich dafür zu „Mein Inventar“.',
    ],
  },
  {
    path: '/vector/inventory', title: 'Mein Inventar',
    steps: () => [
      'Hier stehen nur deine eigenen Lots.',
      'Mit „Lot hinzufügen“ trägst du Material, Menge, Qualität und Ort ein.',
      'Klicke auf ein Material, um seine Lots zu öffnen, zu bearbeiten oder zu löschen.',
      '„Crew-Inventar“ zeigt den gemeinsamen Bestand deiner aktiven Crew.',
    ],
  },
  {
    path: '/vector/blueprints', title: 'Blueprints',
    steps: (features) => features.playerBlueprints
      ? [
          'Wähle zuerst deinen Player, wenn du mehrere hast.',
          'Suche nach dem Namen. In der Spalte „Besitz“ steht, wer den Blueprint hat.',
          'Mit „Besitze ich“ trägst du einen eigenen Blueprint ein.',
        ]
      : [
          'Suche nach dem Namen. In der Spalte „Besitz“ steht, wer den Blueprint hat.',
          'Mit „Besitze ich“ markierst du einen eigenen Blueprint. Ein zweiter Klick nimmt die Markierung zurück.',
        ],
  },
  {
    path: '/vector/fabricator', title: 'Fabricator',
    steps: () => [
      'Suche ein Produkt und wähle es in der Liste aus.',
      'Öffne „Rezept & Crew-Bestand“, um Bedarf und vorhandenes Material zu vergleichen.',
      'Der Fabricator zeigt nur an. Er verbraucht oder reserviert nichts.',
    ],
  },
  {
    path: '/account', title: 'Account & Sicherheit',
    steps: () => ['Hier siehst du deine verknüpften Accounts und wie viele Spielkonten hinterlegt sind.'],
  },
]

/** Short guide for the current page; `null` where no guide exists (e.g. administration). */
export function pageHelp(pathname: string, features: FeatureState): HelpSection | null {
  const entry = PAGE_HELP.find((page) =>
    pathname === page.path || (!page.exact && pathname.startsWith(`${page.path}/`)))
  return entry ? { title: entry.title, steps: entry.steps(features) } : null
}

/** Task guides, independent of the page. */
export function guides(features: FeatureState): HelpSection[] {
  return [
    {
      title: 'Crew wechseln',
      steps: [
        'Öffne oben die Auswahl „Aktive Crew“ und wähle die Crew.',
        'Bist du nur in einer Crew, ist die Auswahl fest.',
        ...(features.crewEntryHref ? ['Einladungen und deine Mitgliedschaften stehen unter „Meine Crews“.'] : []),
      ],
    },
    {
      title: 'Herausfinden, wer einen Blueprint hat',
      steps: [
        'Öffne „Blueprints“ und suche nach dem Namen.',
        `In der Spalte „Besitz“ steht „${features.playerBlueprints ? 'Eigener' : 'Du'}“, wenn du ihn selbst besitzt. Sonst stehen dort die Namen aus deiner aktiven Crew.`,
      ],
    },
    {
      title: 'Material eintragen',
      steps: [
        'Öffne „Inventar“ und bleibe auf „Mein Inventar“.',
        'Wähle „Lot hinzufügen“, fülle die Felder aus und speichere.',
        'Zum Speichern braucht VECTOR zurzeit eine aktive Crew und einen bestätigten Hauptplayer.',
      ],
    },
  ]
}

export const DESKTOP_HELP: readonly string[] = [
  'Die Verbindung startest du in Vector Desktop. Die App öffnet dafür eine Seite in deinem Browser.',
  'Melde dich dort mit deinem VECTOR-Konto an, prüfe den Gerätenamen und bestätige die Verbindung.',
  'Dein Konto muss dafür vom Betreiber freigegeben sein. Fehlt die Freigabe, sagt dir das die Seite.',
  'Hast du die Anmeldung nicht selbst gestartet, schließe die Seite.',
]
