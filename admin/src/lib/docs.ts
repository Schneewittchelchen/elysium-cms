/**
 * Dokumentation im Backend. Kurz und zum Überfliegen: je Kapitel ein „Kurz gesagt“, je Abschnitt ein Satz, ein Schaubild
 * oder eine Tabelle – Einzelheiten stehen hinter „Mehr dazu“. Die Beispiele tragen die Adresse dieser Installation.
 * Text in `Rückstrichen` wird als Code gesetzt, **Sternchen** heben hervor.
 */
export type FigureName = 'structure' | 'publish' | 'visual' | 'headless' | 'marker' | 'mcp';
export type DocBlock =
  | { p: string }
  | { code: string; title?: string }
  | { list: string[] }
  | { steps: string[] }
  | { note: string }
  | { table: [string, string][]; head?: [string, string] }
  | { cards: { title: string; text: string }[] };
export interface DocSection {
  title: string;
  /** Ein Satz, der den Abschnitt zusammenfasst */
  lead?: string;
  figure?: FigureName;
  blocks: DocBlock[];
  /** Einzelheiten, eingeklappt */
  more?: { label: string; blocks: DocBlock[] };
}
export interface DocChapter {
  id: string;
  title: string;
  icon: 'rocket' | 'pencil' | 'image' | 'database' | 'search' | 'plug' | 'cursor' | 'shapes' | 'code' | 'robot' | 'puzzle' | 'users' | 'server' | 'shield';
  audience: 'Redaktion' | 'Entwicklung' | 'Betrieb';
  intro: string;
  /** Kurz gesagt: das Wichtigste in drei Punkten */
  summary: string[];
  sections: DocSection[];
}

/** Reihenfolge der Kapitel: erst Redaktion, dann Entwicklung, dann Betrieb */
const ORDER = ['start', 'redaktion', 'medien', 'datensaetze', 'seo', 'frontend', 'editor', 'typen', 'api', 'mcp', 'extensions', 'benutzer', 'betrieb', 'sicherheit'];

export function buildDocs(origin: string): DocChapter[] {
  const chapters: DocChapter[] = [
    {
      id: 'start',
      title: 'Erste Schritte',
      icon: 'rocket',
      audience: 'Redaktion',
      intro: 'In fünf Minuten zur ersten veröffentlichten Seite.',
      summary: ['Seite anlegen, Elemente hinzufügen, veröffentlichen – mehr braucht es nicht.', 'Mit ⌘K (Strg+K) springst du zu jeder Seite und Funktion.', 'Nichts geht verloren: Versionen und Papierkorb fangen Fehler auf.'],
      sections: [
        {
          title: 'Die erste Seite',
          lead: 'Vier Schritte.',
          blocks: [{ steps: ['Unter **Seiten** auf „Neu“ klicken und einen Titel vergeben.', 'Auf **Element hinzufügen** klicken und einen Baustein wählen, zum Beispiel „Text“.', 'Felder ausfüllen und **Speichern** – das ist dein Arbeitsstand.', '**Veröffentlichen** – jetzt sehen Besucher die Seite.'] }],
        },
        {
          title: 'Wo finde ich was?',
          lead: 'Das Menü links, von oben nach unten.',
          blocks: [
            { table: [['Übersicht', 'was zuletzt geändert wurde und was noch nicht live ist'], ['Seiten', 'Seitenbaum und Inhalte als Liste'], ['Visuell bearbeiten', 'direkt in der Website arbeiten'], ['Datensätze', 'Sammlungen wie Produkte oder Team'], ['Bausteine', 'Inhaltstypen, Vorlagen und globale Blöcke'], ['Medien', 'Bilder und Dateien'], ['Weiterleitungen', 'alte Adressen umleiten'], ['Veröffentlichungen', 'mehrere Seiten gemeinsam online stellen – sofort oder zum Termin'], ['Qualitätssicherung', 'Qualität prüfen: tote Links, fehlende Angaben, vergessene Platzhalter'], ['Statistiken', 'wie die Website besucht wird: Besucher, Seiten, Herkunft, Geräte, Ereignisse'], ['Papierkorb', 'Gelöschtes zurückholen']] },
            { p: 'Was zusammengehört, teilt sich einen Menüpunkt – die Reiter stehen oben in der Ansicht: **Bausteine** (Inhaltstypen · Vorlagen · Globale Blöcke), **Benutzer** (Benutzer · Rollen), **Einstellungen** (Allgemein · E-Mail · KI · API-Zugriff · Extensions · Update).' },
            { p: 'Dein eigenes Konto – Name, Passwort, Anmeldeschutz und die **Sprache der Oberfläche** – erreichst du unten links über deinen Namen.' },
          ],
        },
        {
          title: 'Führungen',
          lead: 'Kurze Rundgänge, die an Ort und Stelle zeigen, was wofür da ist.',
          blocks: [
            { p: 'Neue Benutzer werden auf der **Übersicht** begrüßt und bekommen eine Führung durch die Oberfläche angeboten. Beim ersten Besuch eines Bereichs – etwa **Seiten**, **Visuell bearbeiten** oder **Medien** – wird unten rechts dessen Führung angeboten. Sie hebt nacheinander hervor, worum es geht, und erklärt es in ein, zwei Sätzen.' },
            { table: [['Führung ansehen', 'unter **Mein Konto** – jederzeit, auch noch einmal'], ['Führung beenden', 'mit dem × oder der Esc-Taste'], ['Keine Angebote mehr', 'im Angebot „Keine Führungen mehr anbieten“ wählen – oder unter **Mein Konto** ausschalten']] },
            { note: 'Nach einem Update auf diese Version bekommen nur neue Benutzer die Angebote. Wer schon ein Konto hatte, schaltet sie unter **Mein Konto** ein.' },
          ],
        },
        {
          title: 'Schneller arbeiten',
          lead: 'Drei Handgriffe, die sich lohnen.',
          blocks: [{ table: [['⌘K / Strg+K', 'Suche und Befehle: Seite öffnen, Bereich wechseln'], ['⌘S / Strg+S', 'speichern – auch mitten in der Vorschau'], ['Ziehen am Griff', 'Elemente und Seiten umsortieren']] }],
        },
      ],
    },
    {
      id: 'medien',
      title: 'Medien',
      icon: 'image',
      audience: 'Redaktion',
      intro: 'Bilder und Dateien hochladen, ordnen, beschreiben.',
      summary: ['Jede Datei liegt einmal in der Medienverwaltung und wird von Elementen nur verlinkt.', 'Alt-Text und Fokuspunkt pflegst du an der Datei – sie gelten überall.', 'Elysium CMS zeigt, wo eine Datei verwendet wird, bevor du sie löschst.'],
      sections: [
        {
          title: 'Hochladen und ordnen',
          lead: 'Per Knopf oder durch Hineinziehen; Ordner halten die Übersicht.',
          blocks: [{ list: ['Dateien lassen sich zwischen Ordnern verschieben, ohne dass Verweise brechen.', 'Beim Hochladen von Fotos entfernt Elysium CMS die GPS-Koordinaten.'] }],
        },
        {
          title: 'Alt-Text und Fokuspunkt',
          lead: 'Zwei Angaben, die jedes Bild besser machen.',
          blocks: [{ cards: [{ title: 'Alt-Text', text: 'Beschreibt das Bild für Screenreader und Suchmaschinen. Einmal an der Datei gepflegt, gilt er überall.' }, { title: 'Fokuspunkt', text: 'Ein Klick ins Bild markiert das Wichtigste. Zuschnitte richten sich danach – Köpfe werden nicht mehr abgeschnitten.' }] }],
        },
        {
          title: 'Löschen ohne Überraschung',
          lead: 'Vor dem Löschen steht da, welche Seiten die Datei benutzen.',
          blocks: [],
        },
      ],
    },
    {
      id: 'datensaetze',
      title: 'Datensätze',
      icon: 'database',
      audience: 'Redaktion',
      intro: 'Sammlungen wie Produkte, Team oder Standorte.',
      summary: ['Ein Datensatz ist ein Eintrag einer Sammlung – einmal gepflegt, an vielen Stellen verwendbar.', 'Wie Seiten haben Datensätze Arbeitsstand, Veröffentlichen und Versionen.', 'Elemente verweisen über ein Feld vom Typ „Datensatz“ darauf.'],
      sections: [
        {
          title: 'Wann Datensatz, wann Element?',
          lead: 'Faustregel: Kommt etwas auf mehreren Seiten vor, ist es ein Datensatz.',
          blocks: [{ cards: [{ title: 'Element', text: 'Gehört zu genau einer Seite: ein Hero, ein Textabschnitt, eine FAQ.' }, { title: 'Datensatz', text: 'Steht für sich: ein Produkt, eine Person, ein Standort. Seiten zeigen ihn nur an.' }] }],
        },
        {
          title: 'Pflegen',
          lead: 'Unter „Datensätze“ – je Sammlung eine Liste.',
          blocks: [{ list: ['Anlegen, bearbeiten, veröffentlichen wie bei Seiten.', 'Jede Veröffentlichung ist eine Version und lässt sich wiederherstellen.', 'Gelöschtes liegt im Papierkorb.'] }],
        },
      ],
    },
    {
      id: 'seo',
      title: 'SEO, Weiterleitungen & Planung',
      icon: 'search',
      audience: 'Redaktion',
      intro: 'Gefunden werden, nichts kaputt machen, Termine einhalten.',
      summary: ['SEO-Titel und Beschreibung pflegst du je Seite im Reiter „SEO“.', 'Benennst oder verschiebst du eine Seite, leitet die alte Adresse von selbst weiter.', 'Seiten und Elemente lassen sich auf einen Zeitraum planen.'],
      sections: [
        {
          title: 'SEO-Angaben',
          lead: 'Im Reiter „SEO“ einer Seite.',
          blocks: [{ table: [['SEO-Titel', 'steht im Suchergebnis und im Tab des Browsers'], ['Beschreibung', 'der kurze Text unter dem Titel im Suchergebnis'], ['Nicht indexieren', 'bittet Suchmaschinen, die Seite auszulassen'], ['Vorschaubild', 'für geteilte Links in sozialen Netzwerken']] }],
          more: { label: 'Sitemap und robots.txt', blocks: [{ p: `Beides erzeugt Elysium CMS selbst: \`${origin}/sitemap.xml\` und \`${origin}/robots.txt\`. Der Inhalt der robots.txt steht unter Einstellungen.` }] },
        },
        {
          title: 'Weiterleitungen',
          lead: 'Alte Adressen führen nicht ins Leere.',
          blocks: [{ list: ['**Automatisch**: Wird eine veröffentlichte Seite verschoben oder umbenannt, legt Elysium CMS eine dauerhafte Weiterleitung von der alten Adresse an.', '**Manuell**: Unter „Weiterleitungen“ ergänzt du eigene – auf eine Seite oder eine fremde Adresse. Wer nur einen Seitenbereich hat, leitet nur auf Seiten darin weiter.', 'Die Liste zeigt, wie oft jede Weiterleitung aufgerufen wurde.'] }],
        },
        {
          title: 'Planen',
          lead: 'Online ab, offline ab – für Seiten und für einzelne Elemente.',
          blocks: [{ table: [['Seite', 'unter „Eigenschaften“: „Online ab“ und „Offline ab“'], ['Element', 'in seinen Einstellungen: sichtbar von/bis'], ['Umgebungen', 'Seite oder Element nur in bestimmten Frontends zeigen, z. B. nur im Staging']] }, { note: 'Umgebungen sind kein Schutz: Wer den Namen kennt (etwa „Staging“), kann solche Seiten abrufen. Vertrauliches bleibt besser ein Entwurf.' }],
        },
      ],
    },
    {
      id: 'typen',
      title: 'Inhaltstypen & Felder',
      icon: 'shapes',
      audience: 'Entwicklung',
      intro: 'Bausteine definieren: welche Felder, welche Regeln.',
      summary: ['Ein Inhaltstyp ist entweder ein Element (Baustein einer Seite) oder ein Datensatz-Typ.', 'Zwölf Feldtypen – von Text über Bild bis zu verschachtelten Elementen.', 'Zu jedem Typ erzeugt Elysium CMS TypeScript-Typen und ein Gerüst für dein Framework.'],
      sections: [
        {
          title: 'Feldtypen',
          lead: 'Was ein Feld sein kann und was das Frontend dafür bekommt.',
          blocks: [
            {
              table: [
                ['Text', 'eine Zeile – `string`'],
                ['Textbereich', 'mehrere Zeilen – `string`'],
                ['Rich-Text', 'formatierter Text als Dokumentbaum (Absätze, Listen, Links)'],
                ['Zahl', '`number`'],
                ['Schalter', '`boolean`'],
                ['Auswahl', 'ein oder mehrere vorgegebene Werte'],
                ['Datum', 'ISO-Datum'],
                ['Link', 'auf eine Seite (mit Pfad) oder eine Adresse, optional in neuem Tab'],
                ['Bild / Datei', 'Datei aus den Medien mit Adresse, Alt-Text, Maßen, Fokuspunkt'],
                ['Wiederholfeld', 'Liste gleichartiger Einträge mit eigenen Feldern'],
                ['Elemente', 'verschachtelte Elemente, z. B. für Spalten'],
                ['Datensatz', 'Verweis auf einen oder mehrere Datensätze'],
              ],
              head: ['Feldtyp', 'Liefert'],
            },
          ],
        },
        {
          title: 'Regeln je Feld',
          lead: 'Elysium CMS prüft sie beim Speichern.',
          blocks: [{ list: ['**Pflichtfeld** – ohne Wert lässt sich nicht speichern.', '**Höchstlänge** bei Texten, **Minimum/Maximum** bei Zahlen.', '**Höchstzahl** an Einträgen bei Wiederholfeldern.', '**Erlaubte Typen** bei verschachtelten Elementen.'] }],
        },
        {
          title: 'Schlüssel mit Bedacht wählen',
          lead: 'Der Schlüssel eines Feldes steht im JSON – das Frontend hängt daran.',
          blocks: [{ note: 'Benennst du einen Schlüssel um, findet das Frontend die alten Werte nicht mehr. Die Beschriftung dagegen kannst du jederzeit ändern.' }, { p: 'Tipp für Buttons: Nenne Text und Ziel gleich, etwa `ctaLabel` und `ctaLink` – dann findet der visuelle Editor beim Klick auf den Button das richtige Link-Feld.' }],
        },
      ],
    },
    {
      id: 'benutzer',
      title: 'Benutzer & Rollen',
      icon: 'users',
      audience: 'Betrieb',
      intro: 'Wer darf was – und wo.',
      summary: ['Rechte hängen an Rollen, Personen bekommen Rollen.', 'Eine Rolle lässt sich auf Teile des Seitenbaums beschränken.', 'Niemand kann Rechte vergeben, die er selbst nicht hat.'],
      sections: [
        {
          title: 'Rolle anlegen oder ändern',
          lead: 'Unter Benutzer → Rollen. Der Dialog zeigt je Gruppe eine Zeile.',
          blocks: [
            { list: ['Neben jeder Gruppe steht, wie viel erlaubt ist: „alle“, „keine“ oder „3 von 9“.', '„Alle“ bzw. „Keine“ rechts schaltet die ganze Gruppe; ein Klick auf die Zeile klappt die einzelnen Rechte auf.', 'Hat die Rolle Seitenrechte, steht als letzte Zeile der **Seitenbereich** – dort beschränkst du sie auf Teile des Seitenbaums.'] },
          ],
        },
        {
          title: 'Mitgelieferte Rollen',
          lead: 'Drei für den Anfang – eigene baust du aus Einzelrechten.',
          blocks: [{ table: [['Administrator', 'alles; nicht änderbar, nicht löschbar'], ['Redaktion', 'Seiten anlegen, bearbeiten, veröffentlichen, löschen; Medien'], ['Autor', 'Seiten anlegen und bearbeiten, Medien – nicht veröffentlichen oder löschen']], head: ['Rolle', 'Darf'] }],
        },
        {
          title: 'Seitenbereiche',
          lead: 'Zum Beispiel: Das Karriere-Team arbeitet nur unter „/karriere“.',
          blocks: [{ p: 'Wer nur Rollen mit Seitenbereich hat, sieht im Baum nur diese Bereiche. Das gilt durchgängig – auch für Weiterleitungen, Kommentare, Kennzahlen und KI-Agenten mit seinem Token.' }],
        },
        {
          title: 'Einladen und Passwort vergessen',
          lead: 'Sobald unter **Einstellungen → E-Mail** der Mail-Versand eingerichtet ist.',
          blocks: [
            {
              table: [
                ['Einladung per E-Mail', 'Beim Anlegen einer Person: Sie bekommt einen Link und legt ihr Passwort selbst fest. Der Link gilt 7 Tage.'],
                ['Eingeladen', 'Die Person hat ihr Passwort noch nicht festgelegt und kann sich noch nicht anmelden.'],
                ['Einladung abgelaufen', 'Im Menü „⋯“ auf **Einladung erneut senden** – der alte Link gilt dann nicht mehr.'],
                ['Link zum Zurücksetzen', 'Im Menü „⋯“: Die Person bekommt einen Link und legt ein neues Passwort fest.'],
                ['Passwort vergessen?', 'Auf der Anmeldeseite fordert jede Person selbst einen Link an. Er gilt eine Stunde und funktioniert nur einmal.'],
              ],
            },
          ],
          more: {
            label: 'Gut zu wissen',
            blocks: [
              {
                list: [
                  'Ohne eingerichteten Mail-Versand bleibt alles wie bisher: Du legst das Passwort selbst fest, und die Anmeldeseite zeigt kein „Passwort vergessen?“.',
                  'Ist eine Einladung nicht angekommen, bleibt das Konto trotzdem bestehen. Schick sie über das Menü „⋯“ noch einmal.',
                  'Es gilt immer nur der neueste Link dieser Art. Änderst du die E-Mail-Adresse einer Person, gilt auch dieser nicht mehr.',
                  'Mit dem neuen Passwort ist die Person überall abgemeldet. Nutzt sie eine Authenticator-App, fragt die Anmeldung danach weiter nach dem Code.',
                  'Hat die Person einen Passkey, bestätigt sie das neue Passwort damit. Ist der Passkey weg, setzt du zuerst ihren Anmeldeschutz zurück.',
                  'Deaktivierte Konten bekommen bei „Passwort vergessen?“ keine Mail. Wer eingeladen ist, aber noch deaktiviert, legt sein Passwort fest und kann sich anmelden, sobald du das Konto freischaltest.',
                  'Bei „Passwort vergessen?“ geht an eine Adresse höchstens alle 5 Minuten eine Mail, 5 am Tag. Fordert jemand anderes Links für diese Adresse an, kann die Grenze schon erreicht sein. Der zuletzt geschickte Link gilt trotzdem eine Stunde, und über **Link zum Zurücksetzen** kannst du jederzeit einen neuen schicken.',
                ],
              },
            ],
          },
        },
        {
          title: 'Gesperrt oder Gerät verloren',
          lead: 'In der Benutzerliste, im Menü „⋯“ der Person.',
          blocks: [{ table: [['Entsperren', 'nach zu vielen falschen Passwörtern'], ['Anmeldeschutz zurücksetzen', 'entfernt Authenticator-App und Passkeys'], ['Bearbeiten', 'neues Passwort setzen, Rollen ändern, deaktivieren']] }],
        },
        {
          title: 'Verlauf',
          lead: 'Wer hat wann was getan.',
          blocks: [{ p: 'Unter „Verlauf“ steht jede Änderung mit Person und Zeit – auch Anmeldungen, gesperrte Konten und Aktionen von KI-Agenten.' }],
        },
      ],
    },
    {
      id: 'sicherheit',
      title: 'Sicherheit',
      icon: 'shield',
      audience: 'Betrieb',
      intro: 'Was eingebaut ist und worauf du achten solltest.',
      summary: ['Rechte werden bei jeder Anfrage auf dem Server geprüft.', 'Anmeldung: Bremse gegen Durchprobieren, freiwillig 2FA und Passkeys.', 'Über https betreiben und die öffentliche Adresse einstellen.'],
      sections: [
        {
          title: 'Eingebaut',
          lead: 'Ohne dass du etwas tun musst.',
          blocks: [
            { table: [['Passwörter', 'nur als Hash gespeichert; mindestens 10 Zeichen'], ['Anmelde-Bremse', 'fünf Fehlversuche pausieren den Absender für 15 Minuten'], ['Sitzungen', 'Cookie nur für den Browser, nicht für Skripte; läuft nach Inaktivität ab'], ['Schutz vor fremden Seiten', 'Änderungen brauchen einen Header, den fremde Seiten nicht setzen können'], ['Uploads', 'Dateitypen geprüft; GPS-Daten aus Fotos entfernt'], ['Ausgehende Anfragen', 'Webhooks und Extensions erreichen keine internen Adressen'], ['Dateien', 'Datenbank und Sicherungen nur für den Dienst lesbar']] },
          ],
        },
        {
          title: 'Deine Aufgabe',
          lead: 'Vier Dinge für den Betrieb im Netz.',
          blocks: [{ steps: ['Über **https** ausliefern – am einfachsten mit einem Reverse Proxy davor.', '`ELYSIUM_PUBLIC_URL` auf die öffentliche Adresse setzen.', '`ELYSIUM_TRUST_PROXY` setzen, damit die Adressen der Besucher stimmen.', 'Für Administratoren **Authenticator-App oder Passkey** einrichten.'] }],
        },
        {
          title: 'Öffentlich oder nur mit Token?',
          lead: 'Unter Einstellungen.',
          blocks: [{ p: 'Standardmäßig sind veröffentlichte Seiten ohne Token abrufbar – wie eine Website eben. Wer das nicht will, schaltet es ab; dann braucht jeder Abruf einen Delivery-Token.' }],
        },
      ],
    },
    {
      id: 'redaktion',
      title: 'Inhalte pflegen',
      icon: 'pencil',
      audience: 'Redaktion',
      intro: 'Seiten bauen, Texte ändern, veröffentlichen.',
      summary: ['Eine Seite besteht aus Elementen – Bausteinen wie Hero, Text oder FAQ.', 'Speichern ändert nur deinen Arbeitsstand. Live geht es erst mit „Veröffentlichen“.', 'Unter „Visuell bearbeiten“ arbeitest du direkt in der Website.'],
      sections: [
        {
          title: 'Seiten und Elemente',
          lead: 'Links der Seitenbaum, jede Seite ein Stapel aus Elementen.',
          figure: 'structure',
          blocks: [
            { table: [['Seite', 'hat eine Adresse und Inhalte'], ['Ordner', 'gliedert den Baum, hat selbst keine Inhalte'], ['Link', 'Eintrag in der Navigation, der woandershin führt']] },
          ],
          more: { label: 'Woher kommen die Elemente?', blocks: [{ p: 'Welche Bausteine es gibt und welche Felder sie haben, legt ein **Inhaltstyp** fest (Menüpunkt „Bausteine“). Wie ein Baustein auf der Website aussieht, bestimmt das Frontend.' }] },
        },
        {
          title: 'Zwei Wege zu bearbeiten',
          lead: 'Liste oder Website – beide ändern dieselben Inhalte.',
          blocks: [
            { cards: [{ title: 'Seiten', text: 'Die Arbeitsliste: jedes Element eine Zeile, ein Klick klappt seine Felder auf. Gut für Überblick, Sortieren und alles mit vielen Feldern.' }, { title: 'Visuell bearbeiten', text: 'Die Website selbst: Texte anklicken und tippen, Buttons und Bilder anklicken, Elemente an Ort und Stelle einfügen.' }] },
          ],
        },
        {
          title: 'Direkt in der Website arbeiten',
          lead: 'Anklicken, was du ändern willst.',
          figure: 'visual',
          blocks: [
            { table: [['Text', 'anklicken und tippen'], ['Button', 'anklicken: im Button schreiben, daneben das Link-Ziel wählen'], ['Bild', 'anklicken: tauschen oder entfernen'], ['Gestrichelte Leiste zwischen den Elementen', 'neues Element davor oder danach'], ['Leiste oben rechts', 'Felder, KI, verschieben, duplizieren, löschen'], ['„KI“ in der Leiste', 'sagen, was anders werden soll („kürzer“, „lockerer“) – die KI überarbeitet das Element']] },
          ],
          more: { label: 'Was liegt hinter „Felder“?', blocks: [{ p: 'Alles, was sich nicht anklicken lässt: Auswahlen, Einträge von Listen, noch leere Felder – und über das Regler-Symbol die Einstellungen eines Elements (ausblenden, Zeitraum, Sprungmarke).' }] },
        },
        {
          title: 'Speichern ist nicht veröffentlichen',
          lead: 'Besucher sehen nur den veröffentlichten Stand.',
          figure: 'publish',
          blocks: [
            { table: [['Änderungen offen', 'dein Arbeitsstand weicht vom Live-Stand ab'], ['Verwerfen', 'setzt den Arbeitsstand auf den Live-Stand zurück'], ['Versionen', 'jeder veröffentlichte Stand, wiederherstellbar'], ['Papierkorb', 'gelöschte Seiten und Datensätze']] },
            { p: 'Alle auf einmal: im Seitenbaum oben über „…“ → „Alle veröffentlichen“. Der Dialog zeigt, welche Seiten online gehen; Übersetzungs-Entwürfe gehen nur mit, wenn du es anschaltest. Seiten mit festem Termin bleiben, wie sie sind.' },
            { note: 'Titel, Adresse und SEO-Angaben einer veröffentlichten Seite gelten sofort – dafür brauchst du das Veröffentlichungsrecht.' },
          ],
        },
        {
          title: 'Statistiken: Besucher und Aufrufe',
          lead: 'Wie oft die Website aufgerufen wird – im Menüpunkt „Statistiken“.',
          blocks: [
            { list: ['**Kennzahlen** für 7, 30 oder 90 Tage oder 12 Monate, jeweils mit dem Vergleich zum Zeitraum davor: Besucher, Aufrufe, Seiten je Besuch, Anteil der Besuche mit nur einer Seite, Dauer je Besuch.', 'Oben rechts steht, wie viele Besucher **gerade auf der Website** sind (letzte fünf Minuten).', 'Der **Verlauf** zeigt Besucher oder Aufrufe je Tag; „Als Tabelle“ zeigt dieselben Zahlen zum Nachlesen.', '**Seiten:** die meistbesuchten – und mit welcher Seite Besuche beginnen („Einstieg“). Ein Klick führt in den Editor.', '**Herkunft:** verweisende Websites und Kampagnen (Links mit `?utm_campaign=Name`, z. B. aus dem Newsletter).', '**Geräte:** Smartphone, Tablet oder Computer – dazu Browser, System und Sprache.', '**Ereignisse:** heruntergeladene Dateien und Klicks auf Links zu anderen Websites zählen von selbst; eigene wie „Formular abgeschickt“ lassen sich ergänzen.', 'Für die Übersicht gibt es zwei Widgets dazu: **Besucher** und **Meistbesuchte Seiten** („Übersicht anpassen“).'] },
            { p: 'Gezählt wird ohne Cookies. Besucher zählen je Tag: Wer an zwei Tagen kommt, zählt zweimal. Suchmaschinen und die Vorschau im Backend zählen nicht mit – eigene Besuche auf der Website schon.' },
            { note: 'Zahlen gibt es erst, wenn die Website ihre Aufrufe meldet – einmalig einzurichten, siehe „Statistiken einbinden“ im Kapitel für Entwickler oder der Knopf „Einbinden“ in der Ansicht.' },
          ],
        },
        {
          title: 'Qualitätssicherung: vor dem Veröffentlichen prüfen',
          lead: 'Der Menüpunkt „Qualitätssicherung“ sammelt über alle Seiten, was auffallen sollte.',
          blocks: [
            { table: [['Links ins Leere', 'Buttons und Textlinks zu gelöschten oder unveröffentlichten Seiten'], ['Externe Links', 'auf Knopfdruck wirklich aufgerufen'], ['Pflichtfelder leer', 'Elemente, die so nicht vollständig sind'], ['Platzhalter vergessen', '„Überschrift“ und Beispieltexte aus neu eingefügten Elementen'], ['Bilder ohne Alt-Text', 'für Screenreader und Suchmaschinen'], ['SEO-Angaben fehlen', 'Titel oder Beschreibung'], ['Übersetzung fehlt', 'bei mehreren Sprachen']], head: ['Hinweis', 'Bedeutet'] },
            { p: 'Geprüft wird der Arbeitsstand – also das, was als Nächstes live gehen würde. Von jedem Hinweis führt ein Knopf direkt zur Seite.' },
          ],
        },
        {
          title: 'Vorlagen und globale Blöcke',
          lead: 'Einmal bauen, mehrfach verwenden – als Kopie oder als ein gemeinsamer Inhalt.',
          blocks: [
            { table: [['Vorlage', 'gespeichertes Element oder ganze Seite; beim Einfügen entstehen **eigenständige Kopien**'], ['Globaler Block', 'wird an **einer** Stelle gepflegt und erscheint auf jeder Seite, die ihn zeigt – z. B. ein Kontakt-Band']], head: ['Was', 'Verhält sich so'] },
            { list: ['**Speichern:** Menü (···) am Element → „Als Vorlage speichern“ oder „Als globalen Block“. Eine ganze Seite: Menü (···) im Seitenbaum.', '**Einfügen:** „Element hinzufügen“ → Reiter „Vorlagen“ bzw. „Globale Blöcke“. Neue Seiten können mit einer Seiten-Vorlage starten.', '**Pflegen:** Bausteine → Globale Blöcke. „Vom Block lösen“ am Element macht daraus wieder ein gewöhnliches Element mit demselben Inhalt.'] },
            { note: 'Ein globaler Block wirkt sofort – auch auf veröffentlichten Seiten. Ändern darf ihn deshalb nur, wer veröffentlichen darf.' },
          ],
        },
        {
          title: 'Veröffentlichungen: mehrere Seiten gemeinsam',
          lead: 'Mehrere Seiten und Datensätze sammeln – alles geht in einem Zug online.',
          blocks: [
            { list: ['Unter **Veröffentlichungen** eine anlegen und Seiten oder Datensätze hinzufügen – oder direkt im Editor: Status der Seite → „Gemeinsam veröffentlichen“.', 'Die Liste zeigt vorab, was passieren wird: **geht online**, **wird aktualisiert** oder **keine Änderung**.', '„Jetzt veröffentlichen“ – oder **Termin** setzen („Montag, 9 Uhr“).'] },
            { p: 'Veröffentlicht wird der Stand, den die Einträge in dem Moment haben; bis dahin arbeitest du normal weiter. Es gilt ganz oder gar nicht: Scheitert ein Eintrag (z. B. ein Pflichtfeld fehlt), geht nichts online.' },
            { note: 'Ein Termin läuft mit den Rechten der Person, die ihn gesetzt hat – so, wie sie zum Zeitpunkt der Veröffentlichung sind. Klappt es nicht, steht der Grund an der Veröffentlichung.' },
            { p: 'Ist ein Termin gesetzt, können nur noch Personen, die veröffentlichen dürfen, die Seiten und Datensätze darin ändern. So geht nichts ungeprüft mit online.' },
          ],
        },
        {
          title: 'Zusammen arbeiten',
          lead: 'Sehen, wer da ist – und Notizen hinterlassen.',
          blocks: [{ list: ['Im Kopf des Editors steht, wer die Seite gerade auch offen hat.', '**Kommentare** zur Seite oder zu einem Element, zum Abhaken.', 'Speichert jemand dasselbe Element, fragt Elysium CMS nach, statt zu überschreiben.'] }],
          more: {
            label: 'Rollen und Seitenbereiche',
            blocks: [
              { table: [['Administrator', 'alles'], ['Redaktion', 'anlegen, bearbeiten, veröffentlichen, löschen; Medien'], ['Autor', 'anlegen und bearbeiten – nicht veröffentlichen oder löschen']], head: ['Rolle', 'Darf'] },
              { p: 'Eigene Rollen setzt du aus Einzelrechten zusammen. Eine Rolle lässt sich auf Teile des Seitenbaums beschränken – wer sie hat, sieht und bearbeitet nur diesen Bereich.' },
            ],
          },
        },
        {
          title: 'Mehrere Sprachen',
          lead: 'Jede Seite hat eine Standardsprache und beliebig viele Übersetzungen.',
          blocks: [
            { list: ['Sprachen richtest du unter Einstellungen ein.', 'Im Editor wählst du oben rechts die Sprache. Die Liste sagt zu jeder Sprache, wie weit sie ist: Original, übersetzt, veröffentlicht – oder noch nicht übersetzt.', 'In einer Übersetzung stehen über den Inhalten zwei Knöpfe: **Mit KI übersetzen** (Titel, SEO-Angaben und alle Elemente auf einmal) und **Titel und Adresse übersetzen**. Von Hand geht es am Element: aufklappen, Text ändern, speichern.', 'Reihenfolge und Elemente legst du in der Standardsprache fest – in einer Übersetzung änderst du nur die Inhalte.', 'Was nicht übersetzt ist, wird in der Standardsprache ausgeliefert.', 'Die gewählte Sprache bleibt beim Wechsel der Seite erhalten – wer gerade English pflegt, landet auf der nächsten Seite wieder in English.', 'Der Reiter „Eigenschaften“ gilt in einer Übersetzung für diese Sprache: Titel, Adresse, Navigationstitel und SEO-Angaben. Die Startseite hat auch dort keine eigene Adresse.'] },
          ],
        },
        {
          title: 'Elemente nur in bestimmten Sprachen',
          lead: 'Wenn etwas in einem Land nicht erscheinen darf – oder nur dort.',
          blocks: [
            { list: ['**In einer Übersetzung:** am Element „…“ → „In English ausblenden“. Die anderen Sprachen bleiben, wie sie sind.', '**In der Standardsprache:** am Element unter „Einstellungen“ → „Sprachen“. „Alle Sprachen“ oder einzelne anwählen.', 'Das Element zeigt, was gilt: „nur Deutsch“ oder „in English ausgeblendet“.'] },
            { note: 'Wie jede Änderung an der Seite gilt das erst nach dem Veröffentlichen. Ein auf Sprachen beschränktes Element erscheint in einer später angelegten Sprache nicht von selbst – dort schaltest du es bewusst ein.' },
          ],
        },
        {
          title: 'Sprache der Oberfläche',
          lead: 'Jede Person sieht das Backend in ihrer Sprache.',
          blocks: [
            { list: ['**Selbst wählen:** unten links auf deinen Namen → „Mein Konto“ → „Sprache der Oberfläche“. Nach dem Speichern lädt die Oberfläche neu.', '**Für andere festlegen:** unter Benutzer die Person bearbeiten – dort steht dasselbe Feld.', 'Die Wahl hängt am Benutzer und gilt auf jedem Gerät. Mit den Sprachen der Website hat sie nichts zu tun: Inhalte bleiben, wie sie sind.'] },
            { table: [['Deutsch', 'Ausgangssprache'], ['English · Français · Español · Italiano · Nederlands', 'übersetzt'], ['中文 · 日本語', 'übersetzt']], head: ['Sprache', 'Stand'] },
            { note: 'Die Übersetzungen sind maschinell erstellt. Noch deutsch bleiben vorerst Fehlermeldungen des Servers und die Ansichten der Extensions. Fehlt irgendwo eine Übersetzung, steht dort der deutsche Text.' },
          ],
        },
        {
          title: 'Konto schützen',
          lead: 'Freiwillig, unter „Mein Konto“.',
          blocks: [{ cards: [{ title: 'Authenticator-App', text: 'Beim Anmelden zusätzlich ein Code aus einer App. Bewahre die Wiederherstellungscodes auf – sie werden nur einmal gezeigt.' }, { title: 'Passkey', text: 'Anmelden mit Fingerabdruck, Gesicht oder Geräte-PIN – ohne Passwort.' }] }],
        },
      ],
    },
    {
      id: 'frontend',
      title: 'Frontend anbinden',
      icon: 'plug',
      audience: 'Entwicklung',
      intro: 'Inhalte als JSON abrufen und darstellen.',
      summary: ['Elysium CMS liefert JSON – wie es aussieht, entscheidet dein Frontend.', '`GET /page/<pfad>` liefert Seite, Elemente und Navigation in einem Abruf.', 'Fertige Website-Vorlagen, TypeScript-Typen und ein Gerüst je Inhaltstyp bringt Elysium CMS mit.'],
      sections: [
        {
          title: 'So hängt es zusammen',
          lead: 'Das Backend kennt dein HTML nicht – es liefert nur Daten.',
          figure: 'headless',
          blocks: [],
        },
        {
          title: 'Mit einer Vorlage starten',
          lead: 'Fünf fertige Websites liegen im Projekt unter `starters/`.',
          blocks: [
            { table: [['nuxt', 'Nuxt (Vue) – auf dem Server gerendert'], ['next', 'Next.js (React) – auf dem Server gerendert'], ['react', 'React mit Vite'], ['vue', 'Vue mit Vite'], ['angular', 'Angular']] },
            { code: 'cp -r starters/nuxt ../meine-website\ncd ../meine-website\ncp env.example .env    # Adresse des CMS eintragen\nnpm install\nnpm run dev', title: 'Vorlage herauskopieren und starten' },
            { p: 'Jede Vorlage zeigt alle Seiten, die Navigation und jedes Element einer frischen Installation und spielt mit „Visuell bearbeiten“ zusammen. Trage ihre Adresse unter „Einstellungen → Frontends“ ein und wähle dort das Framework.' },
          ],
        },
        {
          title: 'Eine Seite abrufen',
          lead: 'Der Pfad hinter `/page` ist die Adresse der Seite.',
          blocks: [{ code: `curl ${origin}/page/produkte`, title: 'Abruf' }, { p: 'Jedes Element hat `id`, `type` (Schlüssel des Inhaltstyps) und `data` (die Feldwerte). Das Frontend ordnet jedem `type` eine Komponente zu.' }],
          more: {
            label: 'Antwort ansehen',
            blocks: [
              {
                code: `{
  "site": { "name": "…", "languages": [{ "code": "de", "name": "Deutsch" }], "defaultLanguage": "de" },
  "page": {
    "id": 2, "title": "Produkte", "path": "/produkte", "lang": "de",
    "meta": { "seoTitle": "…", "seoDescription": "…", "noIndex": false },
    "breadcrumbs": [{ "id": 1, "title": "Startseite", "path": "/" }],
    "elements": [
      { "id": 42, "type": "hero", "data": { "headline": "…", "ctaLabel": "…", "ctaLink": { … } } }
    ]
  },
  "navigation": [{ "id": 2, "title": "Produkte", "path": "/produkte", "children": [] }]
}`,
                title: 'Antwort (gekürzt)',
              },
            ],
          },
        },
        {
          title: 'Typen und Vorlagen',
          lead: 'Nicht von Hand tippen.',
          blocks: [{ code: `curl ${origin}/api/delivery/types.ts -o elysium.d.ts`, title: 'TypeScript-Typen aller Inhaltstypen' }, { p: 'Unter „Bausteine → Inhaltstypen“ erzeugt Elysium CMS je Typ ein **Frontend-Gerüst** für dein Framework (Nuxt, Next.js, React, Vue oder Angular), das die Felder ausgibt und für den visuellen Editor markiert.' }],
        },
        {
          title: 'Bilder',
          lead: 'Größe und Format über die Adresse, Zuschnitt um den Fokuspunkt.',
          blocks: [{ code: `<img src="\${image.url}?w=800&h=600&format=webp" alt="\${image.alt}"\n     style="object-position: \${image.focus.x * 100}% \${image.focus.y * 100}%">` }],
          more: { label: 'Was ein Bild-Feld liefert', blocks: [{ table: [['url', 'Adresse der Datei'], ['alt', 'Alt-Text aus der Medienverwaltung'], ['width, height', 'Maße des Originals'], ['focus', 'Fokuspunkt als x und y zwischen 0 und 1']] }] },
        },
        {
          title: 'Entwürfe ansehen',
          lead: 'Mit einem Preview-Token und `?preview=1`.',
          blocks: [{ code: `curl "${origin}/page/produkte?preview=1" \\\n  -H "Authorization: Bearer mdt_…"` }],
        },
        {
          title: 'Statistiken einbinden',
          lead: 'Die Website meldet jeden Seitenaufruf – eine Zeile genügt.',
          blocks: [
            { code: `<script src="${origin}/visits.js" defer></script>`, title: 'Im Kopf der Website' },
            { p: 'Das Skript meldet den ersten Aufruf und jeden Seitenwechsel, auch ohne Neuladen – dazu Downloads und Klicks auf externe Links als Ereignis. Es setzt keine Cookies und speichert nichts im Browser. In der Vorschau des Backends bleibt es stumm.' },
            { code: `<button data-elysium-event="Angebot angefragt">Anfragen</button>\n\n<script>\n  elysiumVisits.event('Newsletter abonniert');\n</script>`, title: 'Eigene Ereignisse' },
            { code: `navigator.sendBeacon('${origin}/api/delivery/visit', JSON.stringify({ p: location.pathname, r: 'woher.example' }));`, title: 'Oder selbst melden – ohne fremdes Skript' },
            { p: '`p` ist der Pfad der Seite. Freiwillig: `r` (Rechnername, von dem der Besuch kam), `w` (Breite des Fensters – daraus wird die Geräteart) und `c` (Name der Kampagne). Ein Ereignis schickt stattdessen nur `{ "e": "Name" }`. Die Antwort ist immer `204`, egal ob gezählt wurde.' },
            { note: 'Gespeichert werden nur Summen je Tag. Um Besucher von Aufrufen zu unterscheiden, bildet Elysium CMS aus IP-Adresse und Browser einen Fingerabdruck mit einem Zufallswert, der täglich wechselt; er wird am Folgetag gelöscht und lässt sich nicht zurückrechnen. Ob das für eure Datenschutzerklärung reicht, klärt bitte mit der zuständigen Person.' },
          ],
        },
        {
          title: 'Live-Updates',
          lead: 'Veröffentlicht jemand etwas, erfährt es das Frontend sofort.',
          blocks: [
            { p: 'Ein kleines Skript hält eine Verbindung zum Backend offen und meldet, was sich für Besucher geändert hat – nur dass, nicht was. Das Frontend lädt dann die Daten der offenen Seite neu.' },
            { code: `<script src="${origin}/live.js"></script>\n<script>\n  elysiumLive.onChange((change) => {\n    // change = { event: 'publish' | 'unpublish' | 'update' | 'move' | 'delete', pageId, path }\n    ladeSeiteNeu();\n  });\n</script>` },
          ],
          more: { label: 'Gut zu wissen', blocks: [{ list: ['Ohne Skript geht es auch: `new EventSource("' + origin + '/api/delivery/events")` und auf das Ereignis `change` hören.', 'Gibt es nur, wenn die Auslieferung öffentlich ist (Einstellungen).', 'Entwürfe lösen nichts aus – gemeldet wird nur, was Besucher betrifft.', 'Hinter einem CDN zusätzlich dessen Cache leeren, z. B. über einen Webhook.'] }] },
        },
        {
          title: 'Mehrere Sprachen',
          lead: 'Übersetzungen haben die Sprache vorn im Pfad.',
          blocks: [{ code: `curl ${origin}/page/en/products` }, { p: 'In der Antwort stehen unter `page.alternates` die Adressen derselben Seite in den anderen Sprachen.' }],
        },
      ],
    },
    {
      id: 'editor',
      title: 'Visueller Editor & Vorschau',
      icon: 'cursor',
      audience: 'Entwicklung',
      intro: 'Dein Frontend mit „Visuell bearbeiten“ verbinden.',
      summary: ['Drei Dinge, einmal eingebaut: Bridge laden, Elemente markieren, Änderungen annehmen.', 'Das gilt dann für alle Inhaltstypen – auch für neue.', 'Dieselbe Markierung nutzt die Vorschau in der Seitenansicht.'],
      sections: [
        {
          title: 'Woran Elysium CMS ein Element erkennt',
          lead: 'Am Knoten mit `data-elysium-element` – seine Kanten sind Anfang und Ende.',
          figure: 'marker',
          blocks: [],
        },
        {
          title: '1 · Bridge laden',
          lead: 'Ein Skript, das Frontend und Editor verbindet. Außerhalb des Editors tut es nichts.',
          blocks: [{ code: `<script src="${origin}/bridge.js"></script>` }],
          more: { label: 'Gut zu wissen', blocks: [{ list: ['Am besten nur laden, wenn die Adresse `?elysium-preview` enthält.', 'Die Adresse des Frontends muss unter Einstellungen eingetragen sein – der Editor lädt es von dort.', 'Liegt der Editor unter einer anderen Adresse als das Skript: `data-admin-origin="https://…"` am Skript angeben.'] }] },
        },
        {
          title: '2 · Elemente markieren',
          lead: 'Eine Zeile, dort wo das Frontend über die Elemente läuft.',
          blocks: [
            {
              code: `<component
  v-for="el in page.elements"
  :key="el.id"
  :is="componentFor(el.type)"
  :data="el.data"
  :data-elysium-element="el.id"
/>`,
              title: 'Vue / Nuxt',
            },
          ],
          more: { label: 'Typische Fehler', blocks: [{ list: ['Markierung sitzt zu weit innen: In Rahmen und Vorschau fehlt alles außerhalb.', 'Außenabstände (`margin`) gehören nicht zum Element, `padding` und Hintergrund schon.', 'Mehrere Wurzelknoten in einer Komponente: einen umschließenden Knoten ergänzen.'] }] },
        },
        {
          title: '3 · Änderungen annehmen',
          lead: 'Der Editor schickt die Seite im selben Format wie `/page` – samt allem, was gerade getippt wird.',
          blocks: [{ code: `onMounted(() => {\n  window.elysium?.onUpdate((json) => {\n    page.value = json; // dieselbe Struktur wie die Antwort von /page\n  });\n});`, title: 'Vue / Nuxt' }],
        },
        {
          title: 'Texte direkt bearbeitbar machen',
          lead: 'Jedes Textfeld bekommt seinen Feldschlüssel.',
          blocks: [{ code: `<h1 data-elysium-field="headline">{{ data.headline }}</h1>` }, { p: 'Das erzeugte Frontend-Gerüst eines Inhaltstyps enthält diese Markierungen bereits.' }],
          more: {
            label: 'Listen und verschachtelte Elemente',
            blocks: [
              {
                code: `<!-- Wiederholfeld: Feld, Position, Unterfeld -->
<li v-for="(item, i) in data.items">
  <span :data-elysium-field="\`items.\${i}.question\`">{{ item.question }}</span>
</li>

<!-- Verschachteltes Element (z. B. in Spalten): Feld, Position, „data“, Unterfeld -->
<h2 :data-elysium-field="\`left.\${i}.data.headline\`">…</h2>`,
              },
            ],
          },
        },
        {
          title: 'Buttons und Bilder',
          lead: 'Funktionieren ohne Zutun – mit einer Ausnahme.',
          blocks: [
            { table: [['Button', 'Link mit Textfeld: Klick lässt im Button schreiben und zeigt das Link-Ziel'], ['Bild', '`<img>` wird am Dateinamen seinem Bild-Feld zugeordnet'], ['Hintergrundbild', 'per CSS gesetzt: erreichbar über „Felder“ am Element']] },
          ],
          more: { label: 'Wenn der falsche Link aufgeht', blocks: [{ p: 'Welches Link-Feld zu einem Button gehört, erkennt Elysium CMS am Namen (`ctaLabel` gehört zu `ctaLink`). Passt das nicht, nenne es ausdrücklich:' }, { code: `<a :href="href" data-elysium-field="ctaLabel" data-elysium-link="ctaLink">{{ data.ctaLabel }}</a>` }] },
        },
        {
          title: 'Wenn etwas nicht geht',
          lead: 'Die häufigsten Ursachen.',
          blocks: [
            { table: [['„ohne Bridge“ über der Vorschau', 'das Frontend lädt `bridge.js` nicht'], ['kein Rahmen beim Überfahren', '`data-elysium-element` fehlt'], ['Änderungen erst nach dem Veröffentlichen', '`elysium.onUpdate` fehlt'], ['„keine Vorlage“ in der Vorschau', 'das Frontend kennt den Inhaltstyp noch nicht'], ['Element erscheint leer', 'blendet sich erst beim Scrollen ein'], ['Akkordeon öffnet nicht', 'neben den Text klicken, nicht in ihn']], head: ['Was du siehst', 'Woran es liegt'] },
          ],
        },
      ],
    },
    {
      id: 'api',
      title: 'Schnittstellen',
      icon: 'code',
      audience: 'Entwicklung',
      intro: 'Alle öffentlichen Adressen und Tokens.',
      summary: ['Lesen geht über einfache GET-Adressen.', 'Vier Token-Typen: Delivery, Preview, Agent, Agent · nur lesen.', 'Webhooks melden Änderungen an dein Frontend.'],
      sections: [
        {
          title: 'Inhalte abrufen',
          lead: `Alle Adressen beginnen mit ${origin}`,
          blocks: [
            {
              table: [
                ['/page/<pfad>', 'Seite mit Elementen und Navigation'],
                ['/api/delivery/navigation', 'Navigation als Baum'],
                ['/api/delivery/routes', 'alle Pfade – für statisches Bauen'],
                ['/api/delivery/pages/<id>', 'Seite über ihre Nummer'],
                ['/api/delivery/records/<typ>', 'Datensätze eines Typs'],
                ['/api/delivery/records/<typ>/<id>', 'ein Datensatz'],
                ['/api/delivery/search?q=…', 'Volltextsuche'],
                ['/api/delivery/redirects', 'Weiterleitungen'],
                ['/api/delivery/events', 'Live-Updates als Ereignis-Strom'],
                ['/api/delivery/visit', 'Seitenaufruf melden (POST) – für die Statistiken'],
                ['/api/delivery/types.ts', 'TypeScript-Typen'],
                ['/sitemap.xml · /robots.txt', 'für Suchmaschinen'],
              ],
              head: ['GET', 'Liefert'],
            },
          ],
        },
        {
          title: 'Tokens',
          lead: 'Anlegen unter „Einstellungen → API-Zugriff“. Mitschicken als `Authorization: Bearer mdt_…`.',
          blocks: [{ table: [['Delivery', 'veröffentlichte Inhalte'], ['Preview', 'zusätzlich Entwürfe mit `?preview=1`'], ['Agent', 'KI-Agenten lesen und pflegen über MCP'], ['Agent · nur lesen', 'KI-Agenten lesen über MCP']], head: ['Typ', 'Wofür'] }, { note: 'Ein Token wird nur einmal beim Anlegen angezeigt.' }, { note: 'Zum Anlegen fragt Elysium nach deinem Passwort. Die Agent- und Preview-Tokens eines Kontos werden widerrufen, wenn es sein Passwort ändert, die Authenticator-App einschaltet oder einen Passkey entfernt – und wenn ein Administrator Passwort oder Anmeldeschutz zurücksetzt. Delivery-Tokens bleiben. Zeigt deine Website Entwürfe, braucht sie danach einen neuen Preview-Token. Ohne Administrator-Rolle siehst du nur deine eigenen Tokens.' }],
        },
        {
          title: 'Webhooks',
          lead: 'Elysium CMS meldet sich bei einer Adresse, wenn sich etwas ändert.',
          blocks: [{ p: 'Typischer Einsatz: das Frontend nach dem Veröffentlichen neu bauen oder seinen Cache leeren. Anlegen unter „Einstellungen → API-Zugriff“; dort steht auch, ob die Zustellung geklappt hat.' }],
        },
      ],
    },
    {
      id: 'mcp',
      title: 'KI-Agenten (MCP)',
      icon: 'robot',
      audience: 'Entwicklung',
      intro: 'Claude, Cursor & Co. pflegen Inhalte.',
      summary: ['Ein Agent verbindet sich mit einem Agent-Token über `/api/mcp`.', 'Er darf genau das, was das Konto hinter dem Token darf.', 'Live geht nichts von selbst – erst mit `publish_page`.'],
      sections: [
        {
          title: 'So funktioniert es',
          lead: 'Der Agent ruft Werkzeuge auf, Elysium CMS prüft jedes Mal die Rechte.',
          figure: 'mcp',
          blocks: [],
        },
        {
          title: 'Einrichten',
          lead: 'Zwei Schritte.',
          blocks: [
            { steps: ['Unter „Einstellungen → API-Zugriff“ einen Token vom Typ **Agent** anlegen.', 'Im Agenten einen MCP-Server vom Typ „HTTP“ eintragen – Adresse und Token wie unten.'] },
            { code: `claude mcp add --transport http elysium ${origin}/api/mcp \\\n  --header "Authorization: Bearer mdt_…"`, title: 'Claude Code' },
          ],
        },
        {
          title: 'Was ein Agent darf',
          lead: 'So viel wie du – nicht mehr.',
          blocks: [{ list: ['Rechte und Seitenbereiche des Kontos, das den Token angelegt hat.', 'Änderungen landen im Arbeitsstand, Gelöschtes im Papierkorb.', 'Im Verlauf steht bei jeder Aktion „über Agent-Token …“.', 'Benutzer, Rollen, Tokens und Einstellungen sind nicht erreichbar.'] }],
        },
        {
          title: 'Werkzeuge',
          lead: '27 Stück, für Seiten, Elemente, Datensätze, Medien und Übersetzungen.',
          blocks: [],
          more: {
            label: 'Alle Werkzeuge',
            blocks: [
              { table: [['Lesen', '`site_info` `list_pages` `get_page` `list_content_types` `search` `list_records` `get_record` `list_media` `get_page_translation`'], ['Seiten', '`create_page` `update_page` `move_page` `publish_page` `unpublish_page` `delete_page`'], ['Elemente', '`add_element` `update_element` `move_element` `delete_element`'], ['Datensätze', '`create_record` `update_record` `publish_record` `unpublish_record` `delete_record`'], ['Medien & Sprachen', '`update_media` `set_page_translation` `set_element_translation`']] },
            ],
          },
        },
      ],
    },
    {
      id: 'extensions',
      title: 'Extensions',
      icon: 'puzzle',
      audience: 'Entwicklung',
      intro: 'Das Backend um eigene Funktionen erweitern.',
      summary: ['Eine Extension ist ein Ordner mit einer `index.ts` unter `extensions/`.', 'Sie kann Inhaltstypen, Routen, Aufgaben, Menüpunkte und Rechte mitbringen.', 'Ein- und ausschalten unter „Einstellungen → Extensions“.'],
      sections: [
        {
          title: 'Was eine Extension kann',
          lead: 'Alles, was über Inhalte pflegen hinausgeht.',
          blocks: [
            { table: [['Inhaltstypen', 'eigene Elemente und Datensatz-Typen mitbringen'], ['Routen', 'eigene Adressen unter `/api/ext/<name>/…`'], ['Aufgaben', 'regelmäßig oder auf Knopfdruck etwas erledigen'], ['Bereiche', 'eigene Menüpunkte im Backend'], ['Rechte', 'eigene Berechtigungen für Rollen'], ['Einstellungen', 'eigene Felder unter „Einstellungen → Extensions“'], ['Ereignisse', 'vor und nach dem Speichern eingreifen']] },
          ],
        },
        {
          title: 'Mitgeliefert',
          lead: 'Vier Extensions als Beispiel und zum Benutzen.',
          blocks: [{ table: [['Formulare', 'Formulare anlegen, auf Seiten einbinden, Einsendungen im Backend'], ['Webhooks', 'Änderungen an fremde Adressen melden'], ['Seiten-Assistent', 'KI, die Seiten anlegt, füllt und übersetzt – eingerichtet unter Einstellungen → KI'], ['Lesezeit', 'kleines Beispiel: rechnet die Lesezeit einer Seite aus']] }],
        },
        {
          title: 'KI einrichten',
          lead: 'Alles zur KI steht an einem Ort: Einstellungen → KI.',
          blocks: [
            { list: ['**KI-Funktionen:** ein Schalter für alles, was mit KI arbeitet – Seiten-Assistent, Hilfs-Assistent, „Mit KI füllen“ und „Mit KI übersetzen“.', '**Zugang:** welcher Anbieter die KI liefert. Oben steht, worüber sie gerade läuft – oder was noch fehlt.', '**Modell:** eine Auswahl aus der Liste, die der Anbieter selbst liefert. Sie lädt neu, sobald du Zugang oder Schlüssel änderst.', '**Ablauf:** ob der Seiten-Assistent erst seinen Plan zeigt, bevor er etwas ausführt.'] },
            { table: [['Claude Code', 'das Programm auf dem Server, angemeldet mit deinem Konto – braucht nichts weiter'], ['Codex', 'ebenso: das Programm auf dem Server, ohne Schlüssel'], ['Anthropic (Claude)', 'braucht einen API-Schlüssel'], ['Google (Gemini)', 'braucht einen API-Schlüssel und ein Modell'], ['OpenAI (GPT)', 'braucht einen API-Schlüssel und ein Modell'], ['Anderer Anbieter', 'alles mit OpenAI-kompatibler Schnittstelle (Mistral, OpenRouter, Ollama …) – braucht Adresse und Modell']], head: ['Zugang', 'Was er braucht'] },
            { p: 'Ohne Auswahl gilt, was eingerichtet ist: ein eingetragener Schlüssel (Anthropic), sonst Claude Code oder Codex auf dem Server. Fehlt dem gewählten Zugang etwas, nimmt Elysium CMS nicht still einen anderen, sondern sagt, was fehlt.' },
            { note: 'Mit Schlüssel rechnet der Anbieter nach Verbrauch ab; über Claude Code oder Codex zählt es zum Kontingent des angemeldeten Kontos. Bei Anbietern außer Claude ist das Antwortformat nicht garantiert – mit kleinen Modellen kann öfter die Meldung „Antwort nicht lesbar“ kommen.' },
            { p: 'Den Hilfs-Assistenten fragen kann jede angemeldete Person. Weil jede Frage an die KI beim Anbieter kostet, sind es höchstens 50 Fragen pro Person und Tag.' },
          ],
          more: { label: 'Für den Betrieb', blocks: [{ p: 'Claude Code und Codex werden ohne Werkzeuge und in einem leeren Ordner aufgerufen – sie liefern nur Text. Liegt ein Programm an einem ungewöhnlichen Ort, nennen `ELYSIUM_CLAUDE_BIN` bzw. `ELYSIUM_CODEX_BIN` den Pfad. Schlüssel lassen sich statt in den Einstellungen auch als `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` oder `GEMINI_API_KEY` in der Umgebung des Servers hinterlegen. In Docker gehen Claude Code und Codex nicht (ein auf dem Rechner installiertes Programm ist im Container nicht zu sehen) – außer in einem eigenen Image mit dem Programm und `ELYSIUM_CLAUDE_BIN` bzw. `ELYSIUM_CODEX_BIN`; die Einstellungen bieten sie dort nicht an.' }] },
        },
        {
          title: 'Mit KI übersetzen',
          lead: 'Bei mehreren Sprachen übersetzt der Seiten-Assistent – eine Seite oder gleich die ganze Website.',
          blocks: [
            { list: ['**In der Übersetzung:** Im Editor wählst du oben rechts die Sprache. Über den Inhalten steht dann „Mit KI übersetzen“ – ein Klick, und die KI übersetzt Titel, SEO-Angaben und alle Elemente. Was schon in dieser Sprache steht, wird nach einer Rückfrage ersetzt.', '**In mehrere Sprachen auf einmal:** in der Standardsprache unter „Assistent“ → „Seite übersetzen“ → „Alle Sprachen“.', '**Die ganze Website:** im **Seiten-Assistenten** unter „Website übersetzen“. Sprache wählen (oder alle) und welche Seiten: nur die ohne Übersetzung, zusätzlich die veralteten oder alle neu.', 'Der Auftrag läuft im Hintergrund, Seite für Seite; der Stand steht in der Ansicht.'] },
            { p: 'Übersetzt werden Titel, Adresse (Slug), Navigationstitel, SEO-Angaben und die Inhalte der Elemente. Verweise, Zahlen und Bilder bleiben, wie sie sind. Die Adresse einer schon veröffentlichten Übersetzung ändert die KI nicht.' },
            { p: 'Alle Seiten auf einmal: im Seitenbaum oben über „…“ → „Alle Seiten übersetzen“. Das startet denselben Auftrag wie „Website übersetzen“ im Seiten-Assistenten; „veraltet“ zählt dabei auch Seiten, bei denen ein Text im Original nach dem Übersetzen geändert wurde.' },
            { p: 'Nur die Eigenschaften übersetzen lassen: In der Übersetzung im Reiter „Eigenschaften“ füllt „Mit KI übersetzen“ Titel, Adresse, Navigationstitel und SEO-Angaben aus – du prüfst und speicherst.' },
            { p: 'Nur ein einzelnes Element übersetzen lassen: In der Übersetzung steht an jedem Element der Knopf „Mit KI übersetzen“. Der Rest der Seite bleibt, wie er ist.' },
            { p: 'Änderst du später den Text im Original, merkt Elysium CMS das: In der Übersetzung steht am Element „Original geändert“. Lass es dort neu übersetzen – oder bestätige mit „Passt noch“, dass die Übersetzung weiter stimmt.' },
            { note: 'Neue Übersetzungen sind Entwürfe: Online gehen sie erst, wenn du sie geprüft und veröffentlicht hast. Eine vorhandene Übersetzung wird überschrieben. Ein Auftrag erledigt höchstens 40 Übersetzungen – für den Rest startest du ihn noch einmal.' },
          ],
        },
        {
          title: 'Bestehende Website übernehmen',
          lead: 'Der Seiten-Assistent liest eine alte Website und baut sie hier nach.',
          blocks: [
            { list: ['Im **Seiten-Assistenten** unter „Bestehende Website übernehmen“ die Adresse eingeben und wählen, wie viele Seiten höchstens.', 'Der Assistent liest die Startseite und was sie verlinkt, zeigt seinen Plan und legt die Seiten als **Entwürfe** an – mit Hierarchie, Texten und SEO-Angaben.', 'Danach durchsehen, Bilder einsetzen, veröffentlichen. Passt es nicht: „Diesen Auftrag zurücknehmen“.'] },
            { table: [['Wird übernommen', 'Titel, Überschriften, Texte, Listen, Buttons, Beschreibung'], ['Wird nicht übernommen', 'Bilddateien, Formulare, eingebettete Karten und Videos, Gestaltung'], ['Bleibt unberührt', 'alle vorhandenen Seiten – der Import legt nur an']], head: ['', ''] },
            { note: 'Gelesen wird nur, was öffentlich im Netz steht. Wie gut der Nachbau wird, hängt von der alten Website ab: Sauber gegliederte Seiten gelingen besser als solche, deren Inhalt erst ein Skript nachlädt.' },
          ],
        },
        {
          title: 'Eigene Extension anlegen',
          lead: 'Unter „Einstellungen → Extensions“ → „Eigene erstellen“ entsteht das Grundgerüst.',
          blocks: [{ p: 'Ohne Programmieren: Unter **Von der KI schreiben lassen** beschreibst du, was fehlt. Du siehst danach, was die Extension kann, und gibst sie mit deinem Passwort frei. Vorher läuft nichts.' }, { p: 'In der Entwicklung legt das Backend den Ordner selbst an. In Produktion gehört der Code ins Deployment. Die vollständige Beschreibung der Schnittstelle steht in der `README.md` des Projekts.' }],
          more: { label: 'Nach außen telefonieren', blocks: [{ p: 'Für Anfragen an fremde Adressen gibt es `ctx.post(url, body)`. Es lässt keine internen Adressen zu – so kann eine Extension nicht versehentlich ins eigene Netz greifen.' }] },
        },
        {
          title: 'Formulare im Frontend',
          lead: 'Abgeschickt wird direkt an Elysium CMS.',
          blocks: [{ code: `POST ${origin}/api/ext/forms/submit/<element-id>\n\n{ "values": ["Ada", "ada@example.com"], "website": "", "elapsedMs": 8200 }` }],
          more: { label: 'Die Angaben', blocks: [{ table: [['values', 'die Antworten, in der Reihenfolge der Felder'], ['website', 'unsichtbares Feld gegen Spam – muss leer bleiben'], ['elapsedMs', 'Zeit seit dem Laden des Formulars in Millisekunden (Pflicht)'], ['lang', 'Sprache der Seite – wählt das Formular der Übersetzung; Antworten kommen bei „de“ auf Deutsch, sonst auf Englisch']] }] },
        },
      ],
    },
    {
      id: 'betrieb',
      title: 'Betrieb',
      icon: 'server',
      audience: 'Betrieb',
      intro: 'Terminal, Server-Einstellungen, E-Mail, Docker, Sicherungen.',
      summary: ['Alles Wichtige geht auch ohne Browser: `npm run cli -- <befehl>`.', 'Elysium CMS sichert täglich Datenbank und Dateien.', 'Hinter einem Proxy `ELYSIUM_PUBLIC_URL` und `ELYSIUM_TRUST_PROXY` setzen.', 'Mit Docker: `docker compose pull && docker compose up -d` holt die neue Version.'],
      sections: [
        {
          title: 'Befehle im Terminal',
          lead: 'Jeweils mit `npm run cli --` davor.',
          blocks: [
            { table: [['status', 'Zustand anzeigen'], ['create-user', 'Benutzer anlegen'], ['reset-password', 'Passwort zurücksetzen, Konto entsperren'], ['reset-2fa', 'Authenticator-App und Passkeys eines Kontos entfernen'], ['backup', 'Sicherung anlegen'], ['backups', 'Sicherungen anzeigen'], ['restore <name>', 'Sicherung zurückspielen (Server vorher stoppen)'], ['export [datei]', 'Inhalte exportieren'], ['import <datei>', 'Inhalte importieren']], head: ['Befehl', 'Tut'] },
          ],
        },
        {
          title: 'Ausgesperrt?',
          lead: 'Zwei Befehle helfen.',
          blocks: [{ code: `npm run cli -- reset-password   # Passwort vergessen oder Konto gesperrt\nnpm run cli -- reset-2fa        # Handy mit der Authenticator-App weg` }],
        },
        {
          title: 'Einstellungen des Servers',
          lead: 'Als Umgebungsvariablen oder in einer `.env` im Projektordner.',
          blocks: [{ table: [['HOST, PORT', 'Adresse und Port (Standard: 127.0.0.1:4000)'], ['ELYSIUM_PUBLIC_URL', 'öffentliche Adresse – nötig für Passkeys hinter einem Proxy, für CDN-Caching und für Links in Mails'], ['ELYSIUM_TRUST_PROXY', 'welchem Proxy geglaubt wird, z. B. `loopback`'], ['ELYSIUM_DATA_DIR', 'Ordner für Datenbank, Uploads und Sicherungen']] }],
          more: { label: 'Hinter einem Reverse Proxy', blocks: [{ p: '`ELYSIUM_TRUST_PROXY=loopback` setzen und den Proxy `X-Forwarded-For` mit der echten Adresse des Besuchers füllen lassen. Sonst zählt die Anmelde-Bremse alle Besucher als einen. Bemerkt der Server einen Proxy, dem er nicht vertraut, zeigt die Übersicht allen, die Einstellungen verwalten, einen Hinweis. Mit Docker kommt der Proxy aus dem Container-Netz – dort `ELYSIUM_TRUST_PROXY=true`.' }] },
        },
        {
          title: 'E-Mail einrichten',
          lead: 'Unter **Einstellungen → E-Mail** – für „Passwort vergessen?“, Einladungen und Einsendungen aus Formularen.',
          blocks: [
            {
              steps: [
                'Bei **Anbieter** einen Versanddienst wählen: Resend, Brevo oder Mailjet. Alle drei haben einen kostenlosen Tarif, der für ein CMS meist reicht.',
                'Beim Dienst ein Konto anlegen und die eigene Domain bestätigen – der Reiter zeigt die Schritte und führt dorthin.',
                'Den Schlüssel des Dienstes einfügen.',
                'Absender-Adresse und Absender-Name festlegen – so erscheinen die Mails im Postfach. Die Adresse muss zur bestätigten Domain gehören.',
                '**Adresse für Links** prüfen: Dort führen die Links in den Mails hin. Vorgeschlagen ist die Adresse, unter der du das Backend gerade geöffnet hast.',
                'Auf **Test-Mail an mich senden** klicken. Kommt die Mail bei dir an, ist alles bereit.',
              ],
            },
            { p: 'Hast du schon einen Mail-Server, wähle **Eigener Mail-Server** und trage Server, Port, Verschlüsselung, Benutzername und Passwort ein. Das geht mit jedem Anbieter, der SMTP anbietet, zum Beispiel Google Workspace, Microsoft 365, Mailgun oder Postmark. Bei Gmail und Google Workspace brauchst du meist ein App-Passwort statt deines normalen Passworts.' },
            { p: 'Die Zeile oben im Reiter zeigt, ob der Mail-Versand eingerichtet ist – oder was noch fehlt.' },
            { p: 'Mit **Mails senden** schaltest du den Versand aus, ohne etwas zu löschen – zum Beispiel auf einer Staging-Kopie, die keine Mails an echte Personen schicken darf. Schon verschickte Links funktionieren weiter, und die Test-Mail geht trotzdem.' },
          ],
          more: {
            label: 'Für den Betrieb',
            blocks: [
              { p: 'Alles lässt sich auch als Umgebungsvariablen festlegen (Docker, `.env`). Ist `ELYSIUM_SMTP_HOST` gesetzt, kommen alle Werte für den Mail-Server von dort, und der Reiter zeigt sie nur an.' },
              { code: `ELYSIUM_SMTP_HOST=smtp.example.com\nELYSIUM_SMTP_PORT=587\nELYSIUM_SMTP_SECURE=starttls\nELYSIUM_SMTP_USER=cms@example.com\nELYSIUM_SMTP_PASSWORD=…\nELYSIUM_MAIL_FROM="Elysium <cms@example.com>"`, title: 'Umgebungsvariablen' },
              { p: 'Ist `ELYSIUM_PUBLIC_URL` gesetzt, führen die Links in Mails dorthin. Zeigt die Adresse auf localhost, funktionieren die Links nur auf dem Server selbst – der Reiter warnt dann.' },
            ],
          },
        },
        {
          title: 'Mit Docker betreiben',
          lead: 'Ein Container – Inhalte, Uploads und Sicherungen im Volume.',
          blocks: [
            { code: `docker compose up -d                          # starten\ndocker compose logs elysium                   # beim ersten Start: Link zum Installations-Wizard\ndocker compose pull && docker compose up -d   # neue Version holen` },
            { p: 'In der `docker-compose.yml` `ELYSIUM_PUBLIC_URL` auf die Adresse setzen, unter der das Backend erreichbar ist. Das Volume bleibt bei jedem Update erhalten; die Datenbank wird vor jeder Umstellung gesichert.' },
            { p: 'Der Port ist dort nur auf dem Rechner selbst erreichbar (`127.0.0.1:4000:4000`) – für einen Proxy auf demselben Rechner. Sollen andere Rechner ohne Proxy darauf zugreifen, etwa im Heimnetz, die Zeile auf `"4000:4000"` ändern.' },
            { p: 'Befehle im Terminal laufen im Container, zum Beispiel `docker compose exec elysium npm run cli -- reset-password`.' },
          ],
        },
        {
          title: 'Elysium CMS aktualisieren',
          lead: 'Unter **Einstellungen → Update** mit einem Klick.',
          blocks: [
            {
              steps: [
                'Ist eine neue Version da, zeigt die Seitenleiste einen Punkt an **Einstellungen** und die Übersicht einen Hinweis.',
                'Unter **Einstellungen → Update** steht, was neu ist. Bringt die Version größere Änderungen mit, bestätigst du, dass du die Hinweise gelesen hast.',
                '**Jetzt aktualisieren**: Elysium CMS lädt die Version herunter, startet sie zur Probe mit einer Kopie deiner Inhalte und legt eine Sicherung an.',
                'Zum Schluss startet Elysium CMS neu und ist etwa eine Minute nicht erreichbar. Speichern ist nur für einige Sekunden gesperrt.',
              ],
            },
            { note: 'Startet die neue Version nicht, kommt die bisherige automatisch zurück – samt Inhalten. Mit **Zurück zu …** holst du die vorherige Version auch selbst zurück. Muss dabei die Sicherung von vor dem Update zurück, können das nur Administratoren.' },
          ],
          more: {
            label: 'Für den Betrieb',
            blocks: [
              { p: 'Das Update mit einem Klick braucht den Start mit `npm start` (auch in systemd oder pm2) und Schreibrechte im Projektordner. In Docker holst du stattdessen das neue Image (`docker compose pull && docker compose up -d`), in einem Git-Checkout mit `git pull`.' },
              {
                title: 'Im Terminal',
                code: `npm run cli -- update --check      # Gibt es eine neue Version?\nnpm run cli -- update              # Update vorbereiten (Server vorher beenden), danach npm start\nnpm run cli -- update --rollback   # Rückkehr vorbereiten, danach npm start`,
              },
              { p: 'Nachgesehen wird höchstens einmal am Tag bei GitHub – ohne Daten deiner Installation. `ELYSIUM_UPDATE_CHECK=false` schaltet das ab.' },
              { p: 'Jedes Update ist signiert. Elysium CMS setzt nur ein, was sich als echtes Update von Elysium CMS bestätigen lässt – sonst bricht es ab, und es wurde nichts verändert.' },
            ],
          },
        },
        {
          title: 'Sicherungen',
          lead: 'Täglich und vor jedem Import mit „Ersetzen“.',
          blocks: [
            { p: 'Sie liegen im Datenordner und sind nur für den Dienst lesbar. Abschalten lässt sich die tägliche Sicherung unter Einstellungen.' },
            { note: 'Sicherungen wie Passwörter aufbewahren: Die Datenbank darin enthält alles, was im Backend eingetragen ist, im Klartext – das Passwort des Mail-Servers, KI-Schlüssel und die Geheimnisse von Webhooks. Schlüssel aus Umgebungsvariablen stehen nicht darin.' },
          ],
        },
      ],
    },
  ];
  return chapters.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
}
