import Link from 'next/link'
import { FEATURES } from '@/lib/help/feature-state'

/** Where to find the guide for confirming the RSI profile, shown in the help dialog. */
export function RsiGuide() {
  return (
    <>
      {!FEATURES.rsiVerification && (
        <p className="help-dialog__notice">
          Noch nicht freigeschaltet: In dieser Version kannst du die Bestätigung noch nicht starten.
          Blueprints und Crews nutzt du auch ohne sie.
        </p>
      )}
      <p><Link href={FEATURES.rsiHelpHref}>{FEATURES.rsiVerification ? 'Anleitung öffnen' : 'So wird die Bestätigung ablaufen'}</Link></p>
    </>
  )
}
