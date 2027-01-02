import Link from 'next/link'
import { requireUser } from '@/lib/auth/authorization'
import { GettingStartedHint } from '@/components/help/CrewStateHint'
import { NextStep } from '@/components/overview/NextStep'

export const metadata = {
  title: 'Übersicht',
}

type Props = { searchParams?: Promise<{ player?: string | string[] }> }

export default async function VectorPage({ searchParams: query }: Props) {
  const searchParams = await query
  await requireUser()

  return (
    <div className="vector-dashboard">
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">
            VECTOR · USABLE ALPHA
          </p>

          <h1>Übersicht</h1>

          <p className="vector-page-header__description">
            Crew-, Inventar-, Blueprint- und Crafting-Übersicht.
          </p>
        </div>

        <span className="vector-alpha-badge">
          ALPHA
        </span>
      </header>

      <section
        className="vector-dashboard__modules"
        aria-label="VECTOR Alpha Module"
      >
        <Link
          href="/vector/inventory"
          className="vector-module-card vector-module-card--link"
        >
          <span className="vector-module-card__status">
            <span aria-hidden="true">✓</span> VERFÜGBAR
          </span>

          <h2>Inventar</h2>

          <p>
            Persönliche und für die Crew verfügbare Bestände,
            Lots, Qualität und Locations.
          </p>

          <span className="vector-module-card__footer">
            Mein · Crew · Öffnen <span aria-hidden="true">→</span>
          </span>
        </Link>

        <Link
          href="/vector/fabricator"
          className="vector-module-card vector-module-card--link"
        >
          <span className="vector-module-card__status">
            <span aria-hidden="true">✓</span> VERFÜGBAR
          </span>

          <h2>Fabricator</h2>

          <p>
            Produkt wählen, Rezept prüfen und mit dem
            Crew-Materialbestand vergleichen.
          </p>

          <span className="vector-module-card__footer">
            Rezept · Crew · Öffnen <span aria-hidden="true">→</span>
          </span>
        </Link>

        <Link
          href="/vector/blueprints"
          className="vector-module-card vector-module-card--link"
        >
          <span className="vector-module-card__status">
            <span aria-hidden="true">✓</span> VERFÜGBAR
          </span>

          <h2>Blueprints</h2>

          <p>
            LIVE Blueprint-Katalog durchsuchen und
            eigenen Besitz manuell markieren.
          </p>

          <span className="vector-module-card__footer">
            Katalog · Besitz · Öffnen <span aria-hidden="true">→</span>
          </span>
        </Link>
      </section>

      <NextStep address={searchParams?.player} />
      <GettingStartedHint />

      <section className="vector-dashboard__status" aria-label="Projektstand">
        <div>
          <span>AKTUELLER STAND</span>
          <strong>Inventar · SCMDB Locations · Blueprints · Fabricator</strong>
        </div>

        <div>
          <span>NÄCHSTER MEILENSTEIN</span>
          <strong>Fabricator Quality &amp; Stats</strong>
        </div>
      </section>
    </div>
  )
}
