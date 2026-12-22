import Link from 'next/link'
import { RSI_SETTINGS_URL } from '@/lib/players/rsi-verification'

export const metadata = { title: 'Hilfe: RSI-Profil bestätigen | VECTOR' }

const settings = <a href={RSI_SETTINGS_URL} target="_blank" rel="noopener noreferrer">RSI-Profileinstellungen</a>

export default function RsiVerificationHelpPage() {
  return (
    <article className="help-page">
      <h1>Dein RSI-Profil in VECTOR bestätigen</h1>
      <p>
        Mit einem kurzen Eintrag in deiner öffentlichen RSI-Biografie zeigst du, dass du dieses Profil bearbeiten
        kannst. Du brauchst dafür nur VECTOR und die RSI-Website. Die Desktop-App kann geschlossen bleiben.
      </p>
      <p>
        <strong>Verwende nur einen Code, den du selbst in deinem VECTOR-Konto für diesen Handle angefordert hast.</strong>{' '}
        Übernimm keine Codes aus Nachrichten. Gib dein RSI-Passwort und deine Zwei-Faktor-Codes ausschließlich bei RSI ein.
      </p>

      <h2>Schritt für Schritt</h2>
      <ol>
        <li>
          <strong>Spielkonto wählen.</strong> Öffne <Link href="/account/security#spielkonten">Account &amp; Sicherheit → Spielkonten</Link>{' '}
          und wähle beim gewünschten Player „RSI-Profil bestätigen“. Vergleiche den angezeigten Handle mit dem Feld{' '}
          <strong>Handle</strong> in deinen {settings}. Der Anzeigename kann davon abweichen. Bearbeite den Handle nicht.
        </li>
        <li>
          <strong>Code anfordern und kopieren.</strong> Klicke auf „Code anfordern“ und dann auf „Code kopieren“. Ist das
          Kopieren gesperrt, markiert VECTOR den Code und du kopierst ihn selbst. Der Code gilt 15 Minuten und nur für
          diesen Player. Lass den VECTOR-Tab geöffnet.
        </li>
        <li>
          <strong>Biografie öffnen.</strong> Melde dich auf der RSI-Website mit dem passenden Spielkonto an. „RSI-Profil öffnen“ führt
          dich in einem neuen Tab dorthin. Scrolle in den
          Profileinstellungen bis <strong>Biography</strong> unter <strong>Website</strong> und klicke rechts auf den Pfeil.
          Das Fenster <strong>Edit Biography</strong> öffnet sich.
        </li>
        <li>
          <strong>Eine Zeile ergänzen.</strong> Setze im Feld <strong>Personal summary (optional)</strong> den Cursor ans
          Textende. Beginne eine neue Zeile und füge dort nur den kopierten Code ein. Bei leerem Feld genügt der Code
          allein. Lass deinen bisherigen Text stehen. Prüfe am Zeichenzähler, ob die ganze Zeile hineinpasst. Klicke auf{' '}
          <strong>APPLY</strong>.
        </li>
        <li>
          <strong>Prüfung starten.</strong> Wechsle zurück zu VECTOR und klicke auf „Jetzt verifizieren“. VECTOR zeigt dir
          das Ergebnis für den ausgewählten Handle an.
        </li>
        <li>
          <strong>Code entfernen.</strong> Nach der Bestätigung öffnest du <strong>Biography</strong> erneut, entfernst nur
          die Codezeile und speicherst mit <strong>APPLY</strong>. Die Bestätigung bleibt erhalten. Entferne den Code auch,
          wenn du mit „Abbrechen“ aufhörst oder er abgelaufen ist.
        </li>
      </ol>
      <p>
        <strong>Mehrere Spielkonten?</strong> Wiederhole die Schritte für jedes Profil mit einem eigenen Code. Kontrolliere
        vor dem Einfügen besonders, welches Konto auf der RSI-Website angemeldet ist.
      </p>

      <h2>Was prüft VECTOR?</h2>
      <p>
        Die Codezeile ist bis zum Entfernen öffentlich sichtbar. Mit „Jetzt verifizieren“ löst du einen einzelnen Abruf
        deines öffentlichen <strong>Citizen Dossier</strong> aus. VECTOR vergleicht die Profiladresse, das Feld{' '}
        <strong>Handle name</strong> und die vollständige Codezeile unter <strong>Bio</strong>. VECTOR meldet sich dafür
        nicht bei RSI an und kann deine Biografie nicht ändern. Es gibt keine laufende Überwachung.
      </p>
      <p>
        VECTOR speichert für die Prüfung einen Prüfwert und die Zuordnung zum Spielkonto. Der Prüfwert wird beim
        Abschluss, bei Abbruch oder Ersatz gelöscht, sonst nach dem Ablauf bei der nächsten Anforderung eines Codes. Der
        Vorgang ohne Prüfwert verschwindet frühestens nach sieben Tagen. Bei Erfolg werden Bestätigungsstatus, Methode und
        Zeitpunkt festgehalten. Der Klartextcode, deine Biografie und die Profilseite werden nicht gespeichert.
      </p>
      <p>
        Die Bestätigung belegt, dass du das Profil zum Prüfzeitpunkt bearbeiten konntest. Sie ist keine offizielle
        Bestätigung durch CIG und überträgt weder Besitz noch Crew-Rechte.
      </p>

      <h2>Wann brauche ich die Bestätigung?</h2>
      <p>
        Deine Blueprints verwaltest und synchronisierst du auch ohne RSI-Bestätigung. Für öffentliche Handelsangebote,
        externe Verkaufsfunktionen wie UEX und den Hinweis „bestätigt“ brauchst du ein bestätigtes Profil. Diese
        Verkaufsfunktionen gibt es in VECTOR noch nicht. Die Bestätigung gilt nur für den ausgewählten Player. Für den
        Verkauf über einen Drittanbieter brauchst du zusätzlich dessen Freigabe.
      </p>
      <p>
        Auch dein eigenes Inventar soll ohne Bestätigung nutzbar sein. Zurzeit verlangt das Lager zum Eintragen noch
        einen bestätigten Hauptplayer. Diese Einschränkung wird mit dem Umbau des Inventars entfernt.
      </p>

      <h2>Kann ich ohne Bestätigung mit meiner Crew spielen?</h2>
      <p>
        Ja. Gehört dein Konto zu einer Crew und trittst du ihr mit deinem Player bei, siehst du die gemeinsamen Baupläne
        und teilst deine eigenen. Neben deinem Handle steht bis zur Bestätigung „unbestätigt“. Du entscheidest für jeden
        deiner Player einzeln, welchen Crews er beitritt. Die Bestätigung verleiht keine zusätzlichen Crew-Rollen.
      </p>

      <h2 id="widerspruch">Was passiert bei widersprüchlichen Nachweisen?</h2>
      <p>
        Niemand kann deine Bestätigung durch bloßes Eintippen deines Handles aufheben. Erst wenn ein anderes
        VECTOR-Konto einen gültigen eigenen Code im selben RSI-Profil nachweist, müssen beide Seiten das Profil erneut
        bestätigen. VECTOR zeigt dir dann oben „RSI-Bestätigung prüfen“ und beim Player, was zu tun ist. Öffne dafür
        selbst VECTOR und verwende ausschließlich deinen neuen Code. Bis zur Klärung gilt der Handle als „unbestätigt“.
      </p>
      <p>
        Kann nur eine Seite die Kontrolle erneut belegen, kann sie die Bestätigung erhalten. Wer zuerst fertig ist,
        gewinnt dadurch nicht. Bei zwei oder keinem erfolgreichen Nachweis oder wenn eine Seite wegen technischer
        Probleme nicht prüfen konnte, ist eine unabhängige Klärung nötig. Deine Baupläne, dein Inventar und deine
        Crew-Rollen wechseln dabei niemals zu einem anderen Konto.
      </p>

      <h2 id="probleme">Wenn es nicht klappt</h2>
      <dl>
        <dt>Code nicht gefunden</dt>
        <dd>
          Prüfe Handle, vollständige Codezeile und <strong>APPLY</strong>. Öffne dein öffentliches Dossier. Sobald die Zeile
          unter <strong>Bio</strong> genau einmal sichtbar ist, wähle „Erneut prüfen“.
        </dd>
        <dt>Code abgelaufen, abgebrochen oder ersetzt</dt>
        <dd>Entferne die alte Zeile. Fordere in VECTOR einen neuen Code an und speichere nur diesen in der Bio.</dd>
        <dt>Kein passendes Profil</dt>
        <dd>Der Handle in VECTOR weicht von deinem RSI-Handle ab. Entferne den Player und lege ihn mit dem genauen Handle neu an.</dd>
        <dt>Zu wenig Platz</dt>
        <dd>
          Sichere deine Bio zuerst privat. Kürze sie nur, wenn du das möchtest, und stelle sie danach wieder her. Auch die
          manuelle Prüfung braucht die vollständige Codezeile.
        </dd>
        <dt>Zu viele Versuche</dt>
        <dd>Zwischen zwei Prüfungen liegen mindestens 10 Sekunden. Je Code sind 10 Prüfungen möglich, je Stunde 10 neue Codes.</dd>
        <dt>Profil vorübergehend nicht lesbar</dt>
        <dd>
          Versuche es später erneut. Bei technischen Problemen kannst du „Manuelle Prüfung anfragen“ wählen. Enthält deine
          Bio Links oder besondere Formatierung, kann die automatische Prüfung sie nicht auswerten.
        </dd>
        <dt>Neu bestätigen oder Klärung nötig</dt>
        <dd>Lies den Abschnitt <a href="#widerspruch">Was passiert bei widersprüchlichen Nachweisen?</a></dd>
        <dt>Zuordnung unklar oder bereits belegt</dt>
        <dd>Wende dich an den Betreiber von VECTOR. Eine bestehende Zuordnung wird nicht automatisch übertragen.</dd>
      </dl>

      <h2>Manuelle Prüfung</h2>
      <p>
        Bei der manuellen Ausnahmeprüfung liest eine berechtigte, unabhängige Person den gültigen Code direkt in deinem
        öffentlichen Dossier. Halte die Zeile bis zur Prüfung oder zum Ablauf sichtbar. Ist der Code inzwischen abgelaufen,
        fordere für den Prüftermin einen neuen an. Sende keine Screenshots, Zugangsdaten oder Codes an den Betreiber.
      </p>
    </article>
  )
}
