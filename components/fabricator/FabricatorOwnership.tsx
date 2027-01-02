import { crewLine, ownLine, type FabricatorOwnership as Ownership, type OwnershipLine } from '@/lib/fabricator/fabricator-ownership'

const GLYPH: Record<OwnershipLine['kind'], string> = { own: '●', available: '◆', missing: '✕', unknown: '○', none: '–' }

function Line({ line }: { line: OwnershipLine }) {
  return <span className={`fabricator-ownership--${line.kind}`}><span aria-hidden="true">{GLYPH[line.kind]}</span> {line.text}</span>
}

/** Own blueprint, help from the crew and material are three answers; none stands for another. */
export function FabricatorOwnership({ ownership, tag, material }: { ownership: Ownership; tag: string; material: React.ReactNode }) {
  return (
    <section className="fabricator-ownership" aria-label="Blueprint und Material">
      <dl>
        <div><dt>Eigener Blueprint</dt><dd><Line line={ownLine(ownership, tag)} /></dd></div>
        <div><dt>Hilfe aus der Crew</dt><dd><Line line={crewLine(ownership, tag)} /></dd></div>
        <div><dt>Material der Crew</dt><dd>{material}</dd></div>
      </dl>
    </section>
  )
}
