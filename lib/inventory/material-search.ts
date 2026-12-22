export type MaterialUnits = Record<string, 'count' | 'volume'>

/** The LIVE material with exactly this name, ignoring case and outer spaces. Never the nearest match. */
export function findMaterial(units: MaterialUnits, input: string): string | null {
  const name = input.trim()
  if (Object.hasOwn(units, name)) return name
  const wanted = name.toLocaleLowerCase('de')
  const matches = Object.keys(units).filter((entry) => entry.toLocaleLowerCase('de') === wanted)
  return matches.length === 1 ? matches[0] : null
}
