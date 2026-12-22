/** Who sees a lot. The same words in the quick entry, in the list and in the help. */
export const visibilityText = (isPrivate: boolean): string =>
  isPrivate ? 'Nur für dich' : 'Für alle aktuellen und künftigen Crews dieses Players sichtbar'

export const visibilityLabel = (isPrivate: boolean): string => isPrivate ? 'Privat' : 'Geteilt'
