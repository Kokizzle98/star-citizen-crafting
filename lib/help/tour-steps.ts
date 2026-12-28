import type { FeatureState } from './feature-state'
import type { CrewStatus } from './help-content'

// Stations of the guided tour. `targets` are CSS selectors of real elements;
// every element found is highlighted together. The tour never clicks them.
// `route: null` keeps the current page.

export type TourStep = {
  id: string
  title: string
  text: string
  route: string | null
  targets: readonly string[]
}

function crewText(status: CrewStatus, features: FeatureState): string {
  const invites = features.crewEntryHref ? ' Einladungen und Mitgliedschaften findest du unter „Meine Crews“.' : ''
  switch (status) {
    case 'none':
      return features.crewEntryHref
        ? 'Du bist noch in keiner Crew. Öffne „Meine Crews“. Dort kannst du eine Einladung annehmen oder selbst eine Crew erstellen. Eingeladen wirst du über deinen VECTOR-Spitznamen, den du dort festlegst.'
        : 'Du bist noch in keiner Crew. Einladungen lassen sich in dieser Version noch nicht hier annehmen.'
    case 'unselected':
      return `Wähle unter „Aktive Crew“ die Crew, deren Daten du sehen möchtest.${invites}`
    case 'error':
      return `Deine Crew-Daten sind gerade nicht geladen. Normalerweise wechselst du hier deine aktive Crew.${invites}`
    default:
      return `Unter „Aktive Crew“ wechselst du die Crew, wenn du in mehreren bist.${invites}`
  }
}

export function buildTour(crew: CrewStatus, features: FeatureState): TourStep[] {
  return [
    {
      id: 'overview', route: null, targets: ['.vector-sidebar__nav'],
      title: 'Übersicht und Navigation',
      text: 'Hier findest du alle Module. „Übersicht“ zeigt den aktuellen Stand. Die aktive Seite ist mit einem blauen Balken markiert. „Bald“ heißt: noch nicht verfügbar.',
    },
    {
      id: 'player-crew', route: null,
      targets: ['.vector-topbar__player', '.vector-topbar__crew-choice', '[data-tour="meine-crews"]'],
      title: 'Player und Crew',
      text: `„Player“ ist dein Spielcharakter. Hast du mehrere, wählst du hier, wessen Daten alle Seiten zeigen. ${crewText(crew, features)}`,
    },
    {
      id: 'blueprints', route: '/vector/blueprints',
      targets: ['.blueprint-filter-controls'],
      title: 'Blueprints',
      text: features.playerBlueprints
        ? 'Suche hier nach einem Namen. „Eigene“ besitzt du selbst. „Verfügbar“ besitzt jemand anderes in der aktiven Crew. „Unbekannt“ heißt: Kein Besitzer ist eingetragen. Das heißt nicht, dass der Blueprint fehlt.'
        : 'Suche hier nach einem Namen. In der Spalte „Besitz“ heißt „Du“: Du besitzt ihn selbst. „Crew“ heißt: Jemand anderes in der aktiven Crew besitzt ihn. „Nicht bekannt“ heißt nicht, dass er fehlt.',
    },
    {
      id: 'inventory', route: '/vector/inventory', targets: ['.inventory-switch', '.inventory-add'],
      title: 'Inventar',
      text: `„Mein Inventar“ gehört deinem Player, auch ohne Crew. Mit „Lot hinzufügen“ trägst du Material ein. „Crew-Inventar“ zeigt nur an. Alles hier ist LIVE-Bestand. ${features.privateLots
        ? 'Neue Lots sehen alle Crews dieses Players. Mit „Privat“ siehst nur du das Lot. Die Tour selbst trägt nichts ein.'
        : 'Private Lots gibt es noch nicht: Deine aktive Crew sieht alle deine Lots.'}`,
    },
    {
      id: 'fabricator', route: '/vector/fabricator', targets: ['.fabricator-filters'],
      title: 'Fabricator: Produkt wählen',
      text: 'Suche ein Produkt und wähle es in der Liste. Sein Rezept erscheint im Detailbereich.',
    },
    {
      id: 'fabricator-materials', route: '/vector/fabricator', targets: ['.fabricator-pane--detail'],
      title: 'Fabricator: Material vergleichen',
      text: 'Hier vergleichst du nach der Auswahl das Rezept mit dem Material deiner aktiven Crew. Ein verfügbarer Blueprint allein heißt nicht, dass genug Material da ist.',
    },
    {
      id: 'account-help', route: null, targets: ['#vector-help-button', '.vector-account__trigger'],
      title: 'Konto und Hilfe',
      text: `Rechts oben öffnest du dein Konto: Spielkonten, automatische Blueprint-Übernahme und Abmelden. ${features.rsiVerification
        ? 'Dort bestätigst du auch dein RSI-Profil.'
        : 'Die Bestätigung deines RSI-Profils ist noch nicht freigeschaltet.'} Unter „? Hilfe“ findest du Anleitungen, Begriffe, Hinweise zu Vector Desktop und diese Tour.`,
    },
  ]
}
