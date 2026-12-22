import type { FeatureState } from './feature-state'

// German help texts as data. Nothing here may promise a function that the
// current build does not have; see feature-state.ts.

export type CrewStatus = 'active' | 'unselected' | 'none' | 'error'

export type TermId =
  | 'player' | 'nickname' | 'crew' | 'lot' | 'private' | 'quality' | 'location'
  | 'own' | 'available' | 'unknown' | 'craftable' | 'usable'

export type Term = { title: string; text: string }

export const NICKNAME_TEXT =
  'Der Name deines VECTOR-Kontos. Du legst ihn unter „Meine Crews“ einmal fest. Andere laden dich darüber ein, nenne ihn deshalb in genauer Schreibweise. Dein RSI-Handle funktioniert dafür nicht.'

export function helpTerms(features: FeatureState): Record<TermId, Term> {
  return {
    player: {
      title: 'Player',
      text: 'Dein Spielcharakter in Star Citizen, erkennbar am RSI-Handle. Jeder Player hat sein eigenes Inventar. Oben steht dein Player, bei mehreren dein Hauptplayer oder ihre Anzahl. „Unbestätigt“ schränkt Blueprints, Inventar und Crews nicht ein.',
    },
    nickname: {
      title: 'VECTOR-Spitzname',
      text: NICKNAME_TEXT,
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
        ? 'Ein privates Lot siehst nur du. Es fehlt in jedem Crew-Inventar und in allen Crew-Summen, auch wenn du sie selbst ansiehst. Neue Lots sind geteilt, wenn du nichts änderst.'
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
  'player', 'nickname', 'crew', 'lot', 'private', 'quality', 'location', 'own', 'available', 'unknown', 'craftable', 'usable',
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
          ? 'Öffne „Meine Crews“. Dort kannst du eine Einladung annehmen oder selbst eine Crew erstellen.'
          : 'Einladungen lassen sich in dieser Version noch nicht in VECTOR annehmen.',
      }
    default:
      return { title: '', text: '' }
  }
}

export const WITHOUT_CREW_TEXT =
  'Auch ohne Crew kannst du dein eigenes Inventar führen, den Blueprint-Katalog durchsuchen, deinen Besitz markieren und im Fabricator Rezepte ansehen.'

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
    path: '/vector/crews', title: 'Meine Crews',
    steps: () => [
      'Lege zuerst deinen VECTOR-Spitznamen fest. Über ihn laden dich andere ein.',
      'Bei einer Einladung wählst du, welche deiner Player mitmachen. Fehlt dir ein Player, legst du ihn direkt dort an.',
      'Mit „Crew anlegen“ gründest du eine eigene Crew. Einladen kannst du danach auf ihrer Seite.',
      'Auf der Seite einer Crew stehen Mitglieder und Rollen. Dort kannst du sie auch verlassen.',
    ],
  },
  {
    path: '/vector/inventory/crew', title: 'Crew-Inventar',
    steps: () => [
      'Hier siehst du die geteilten Lots aller Mitglieder deiner aktiven Crew. Private Lots fehlen, auch deine eigenen.',
      'Klicke auf ein Material, um die einzelnen Lots und ihre Player zu sehen.',
      'Ändern kannst du hier nichts. Bei eigenen Lots führt dich das Stift-Symbol zum richtigen Player in „Mein Inventar“.',
    ],
  },
  {
    path: '/vector/inventory', title: 'Mein Inventar',
    steps: () => [
      'Hier steht das Inventar eines deiner Player. Bei mehreren wählst du oben, welches du siehst.',
      'Mit „Lot hinzufügen“ trägst du Material, Menge, Qualität und Ort ein. Das Formular bleibt für den nächsten Eintrag offen.',
      'Klicke auf ein Material, um seine Lots zu bearbeiten oder zu löschen.',
      'Mit „Privat“ oder „Geteilt“ in der Spalte „Sichtbarkeit“ bestimmst du für jedes Lot, ob deine Crews es sehen.',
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
    steps: () => [
      'Unter „Spielkonten“ legst du deine Player an oder entfernst sie.',
      'Die automatische Blueprint-Übernahme schaltest du hier ein oder aus.',
      'Hier meldest du auch Vector Desktop oder alle Geräte ab.',
    ],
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
    ...(features.crewEntryHref ? [{
      title: 'Einer Crew beitreten',
      steps: [
        'Öffne „Meine Crews“ und lege deinen VECTOR-Spitznamen fest. Nenne ihn der Person, die dich einlädt.',
        'Die Einladung erscheint dort. Eine Zahl am Eintrag „Meine Crews“ zeigt sie an.',
        'Wähle mindestens einen Player und nimm die Einladung an. Eine RSI-Bestätigung brauchst du dafür nicht.',
      ],
    }] : []),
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
        'Du brauchst dafür nur einen Player, keine Crew und keine RSI-Bestätigung.',
      ],
    },
    {
      title: 'Menge korrigieren',
      steps: [
        'Öffne in „Mein Inventar“ das Material und wähle beim Lot „Bearbeiten“.',
        'Trage die neue Gesamtmenge ein, nicht den Unterschied, und speichere.',
        'Hat sich das Lot inzwischen anderswo geändert, zeigt VECTOR dir zuerst den aktuellen Stand.',
      ],
    },
    ...(features.privateLots ? [{
      title: 'Lot vor der Crew verbergen',
      steps: [
        'Schalte beim Eintragen „Privat“ ein oder klicke später in der Spalte „Sichtbarkeit“ auf „Geteilt“.',
        'Die Crew sieht das Lot ab ihrer nächsten Abfrage nicht mehr. Menge, Qualität und Ort bleiben gleich.',
        'Ein geteiltes Lot sehen alle aktuellen und künftigen Crews dieses Players.',
      ],
    }] : []),
  ]
}

export const DESKTOP_HELP: readonly string[] = [
  'Die Verbindung startest du in Vector Desktop. Die App öffnet dafür eine Seite in deinem Browser.',
  'Melde dich dort mit deinem VECTOR-Konto an, prüfe den Gerätenamen und bestätige die Verbindung.',
  'Dein Konto muss dafür vom Betreiber freigegeben sein. Fehlt die Freigabe, sagt dir das die Seite.',
  'Hast du die Anmeldung nicht selbst gestartet, schließe die Seite.',
]
