// What the help and the tour may describe. Texts must match the build a person
// is using, so every function that arrives with another work package has ONE
// switch here. Turn a switch on in the same change that delivers the function.

/** Page of "Meine Crews" (invitations, joining, roles). `null`: not part of this build. */
export const CREW_ENTRY_HREF: string | null = null

export type FeatureState = {
  crewEntryHref: string | null
  /** Blueprint page with own / available / missing per player; before that "Du", "Crew", "Nicht bekannt". */
  playerBlueprints: boolean
  /** RSI profile confirmation can be started in the account. */
  rsiVerification: boolean
  /** Own help page for it; `null`: the help dialog shows the guide itself. */
  rsiHelpHref: string | null
  /** A lot can be marked private. */
  privateLots: boolean
}

export const FEATURES: Readonly<FeatureState> = {
  crewEntryHref: CREW_ENTRY_HREF,
  playerBlueprints: false,
  rsiVerification: false,
  rsiHelpHref: null,
  privateLots: false,
}
