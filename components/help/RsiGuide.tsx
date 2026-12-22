import Link from 'next/link'
import { FEATURES } from '@/lib/help/feature-state'

const RSI_SETTINGS_URL = 'https://robertsspaceindustries.com/en/account/settings/profile'

/** Guide for confirming the RSI profile, shown in the help dialog. */
export function RsiGuide() {
  if (FEATURES.rsiHelpHref) {
    return <p><Link href={FEATURES.rsiHelpHref}>Anleitung zum RSI-Profil öffnen</Link></p>
  }

  return (
    <>
      {!FEATURES.rsiVerification && (
        <p className="help-dialog__notice">
          Noch nicht freigeschaltet: In dieser Version kannst du die Bestätigung noch nicht starten.
          So wird sie ablaufen.
        </p>
      )}
      <p>
        Mit einem kurzen Eintrag in deiner öffentlichen RSI-Biografie zeigst du, dass du dieses Profil bearbeiten
        kannst. Du brauchst dafür nur VECTOR und die RSI-Website.
      </p>
      <p>
        <strong>Verwende nur einen Code, den du selbst in deinem VECTOR-Konto für diesen Handle angefordert hast.</strong>{' '}
        Übernimm keine Codes aus Nachrichten. Gib dein RSI-Passwort und deine Zwei-Faktor-Codes ausschließlich bei RSI ein.
      </p>
      <ol>
        <li>
          <strong>Spielkonto wählen.</strong> Vergleiche den Handle in VECTOR mit dem Feld <strong>Handle</strong> in deinen{' '}
          <a href={RSI_SETTINGS_URL} target="_blank" rel="noopener noreferrer">RSI-Profileinstellungen</a>.
          Der Anzeigename kann davon abweichen.
        </li>
        <li>
          <strong>Code kopieren.</strong> Er gilt 15 Minuten und nur für diesen Player. Lass den VECTOR-Tab geöffnet.
        </li>
        <li>
          <strong>Biografie öffnen.</strong> Melde dich bei RSI mit dem passenden Spielkonto an. Öffne in den
          Profileinstellungen <strong>Biography</strong> über den Pfeil rechts.
        </li>
        <li>
          <strong>Eine Zeile ergänzen.</strong> Füge am Ende von <strong>Personal summary</strong> eine neue Zeile nur mit
          dem Code ein. Lass deinen bisherigen Text stehen. Klicke auf <strong>APPLY</strong>.
        </li>
        <li>
          <strong>Prüfung starten.</strong> Klicke in VECTOR auf „Jetzt verifizieren“.
        </li>
        <li>
          <strong>Code entfernen.</strong> Lösche danach nur die Codezeile und speichere mit <strong>APPLY</strong>. Die
          Bestätigung bleibt erhalten.
        </li>
      </ol>
      <p>
        VECTOR liest dafür einmal dein öffentliches Citizen Dossier. VECTOR meldet sich nicht bei RSI an und kann deine
        Biografie nicht ändern. Die Codezeile ist bis zum Entfernen öffentlich sichtbar.
      </p>
      <p>
        <strong>Wofür?</strong> Für öffentliche Handelsangebote, externe Verkaufsfunktionen und den Hinweis „bestätigt“.
        Deine Blueprints und die Crew brauchen keine Bestätigung. Zum Eintragen im Inventar verlangt VECTOR zurzeit noch
        einen bestätigten Hauptplayer. Die Bestätigung gilt je Player.
      </p>
      <p>
        <strong>Code nicht gefunden?</strong> Prüfe Handle, Codezeile und <strong>APPLY</strong>. Ist der Code abgelaufen,
        entferne die alte Zeile und fordere einen neuen an.
      </p>
    </>
  )
}
