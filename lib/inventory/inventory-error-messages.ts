export const INVENTORY_ERROR_MESSAGES = {
  AMOUNT_REQUIRED: 'Bitte eine Menge eingeben.',
  AMOUNT_INVALID_FORMAT:
    'Bitte eine gültige Menge eingeben. Dezimalwerte können mit Komma oder Punkt eingegeben werden.',
  AMOUNT_MUST_BE_POSITIVE:
    'Die Menge muss größer als 0 sein.',
  AMOUNT_NOT_INTEGER:
    'Stückmengen müssen als ganze Zahl eingegeben werden.',
  AMOUNT_NOT_EXACT_MICRO_SCU:
    'Die Menge kann nicht exakt in µSCU dargestellt werden. Bitte eine Menge mit ausreichender Genauigkeit eingeben.',
  AMOUNT_OUT_OF_RANGE:
    'Die eingegebene Menge liegt außerhalb des unterstützten Wertebereichs.',

  UNIT_REQUIRED:
    'Bitte eine Einheit auswählen.',
  UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND:
    'Die ausgewählte Einheit ist für dieses Material nicht zulässig.',

  MATERIAL_REQUIRED:
    'Bitte ein Material auswählen.',
  MATERIAL_UNKNOWN:
    'Dieses Material gibt es im LIVE Katalog nicht. Bitte wähle einen Namen aus der Liste.',
  MATERIAL_UNIT_UNKNOWN:
    'Für dieses Material ist keine eindeutige Mengeneinheit verfügbar. Das Lot kann deshalb nicht gespeichert werden.',

  LOT_MATERIAL_UNKNOWN:
    'Dieses Material steht nicht im LIVE Katalog. Das Lot bleibt unverändert; du kannst es weiterhin privat stellen oder löschen.',
  LOT_ID_INVALID:
    'Das Lot konnte nicht eindeutig bestimmt werden.',
  LOT_NOT_FOUND:
    'Das Lot wurde nicht gefunden oder kann nicht bearbeitet werden.',
  UPDATE_NOT_ALLOWED:
    'Das Lot konnte aufgrund der Zugriffsregeln nicht aktualisiert werden.',
  UPDATE_FAILED:
    'Das Lot konnte nicht aktualisiert werden. Bitte versuche es erneut.',
  DELETE_NOT_ALLOWED:
    'Das Lot konnte aufgrund der Zugriffsregeln nicht gelöscht werden.',
  DELETE_FAILED:
    'Das Lot konnte nicht gelöscht werden. Bitte versuche es erneut.',

  QUALITY_REQUIRED:
    'Bitte eine Qualität eingeben.',
  QUALITY_INVALID:
    'Bitte eine gültige ganzzahlige Qualität eingeben.',
  QUALITY_OUT_OF_RANGE:
    'Die Qualität muss zwischen 0 und 1000 liegen.',

  LOCATION_REQUIRED:
    'Bitte einen Lagerort auswählen.',
  LOCATION_INVALID:
    'Der ausgewählte Lagerort ist nicht mehr verfügbar. Bitte einen anderen Lagerort auswählen.',

  AUTH_REQUIRED:
    'Deine Anmeldung ist nicht mehr gültig. Bitte melde dich erneut an.',
  PLAYER_CONTEXT_REQUIRED:
    'Bitte wähle zuerst den Player, für den du das Lot eintragen möchtest.',
  PLAYER_NOT_ALLOWED:
    'Dieser Player gehört nicht mehr zu deinem Konto. Es wurde nichts gespeichert. Lade die Seite neu.',
  LOT_TARGET_AMBIGUOUS:
    'Es gibt schon mehrere gleiche Lots. VECTOR wählt keines davon aus. Du kannst die Menge als eigenes Lot speichern.',
  LOT_CHANGED:
    'Das Lot wurde inzwischen an anderer Stelle geändert. Es wurde nichts gespeichert. Prüfe den aktuellen Stand und versuche es erneut.',
  LOT_NOT_ASSIGNED:
    'Dieses Lot gehört noch zu keinem Player. Ordne es zuerst zu.',
  LOTS_REQUIRED:
    'Bitte wähle mindestens ein Lot aus.',
  OPERATION_EXPIRED:
    'Die Seite war zu lange geöffnet. Lade sie neu und versuche es erneut.',
  INSERT_NOT_ALLOWED:
    'Das Lot konnte aufgrund der Zugriffsregeln nicht gespeichert werden.',
  INSERT_FAILED:
    'Das Speichern wurde nicht bestätigt. Drücke mit denselben Angaben noch einmal auf „Speichern“, es wird nicht doppelt gebucht.',
} as const

export const INVENTORY_SUCCESS_MESSAGES = {
  LOT_CREATED: 'Lot wurde zum Inventar hinzugefügt.',
  LOT_MERGED: 'Menge wurde dem bestehenden Lot hinzugefügt.',
  LOT_UPDATED: 'Lot wurde aktualisiert.',
  LOT_DELETED: 'Lot wurde aus dem Inventar gelöscht.',
  LOT_PRIVATE: 'Das Lot ist jetzt privat und nur für dich sichtbar.',
  LOT_SHARED: 'Das Lot ist jetzt geteilt und für alle aktuellen und künftigen Crews dieses Players sichtbar.',
  LOTS_ASSIGNED: 'Die Lots sind zugeordnet. Sie bleiben privat, bis du sie freigibst.',
} as const

export type InventoryErrorCode =
  keyof typeof INVENTORY_ERROR_MESSAGES

export type InventorySuccessCode =
  keyof typeof INVENTORY_SUCCESS_MESSAGES

export function getInventoryErrorMessage(
  code: InventoryErrorCode,
): string {
  return INVENTORY_ERROR_MESSAGES[code]
}

export function getInventorySuccessMessage(
  code: InventorySuccessCode,
): string {
  return INVENTORY_SUCCESS_MESSAGES[code]
}
