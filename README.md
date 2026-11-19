# Mediend

Headless CMS auf TypeScript-Basis: Seitenbaum wie in TYPO3, frei definierbare Content-Elemente, Rollen & Rechte, Extensions – und eine Delivery-API, die so simpel ist, wie sie sein sollte:

```
GET https://backend.example.com/page/produkte   →  JSON der Seite „Produkte“
```

| Teil | Technik |
|------|---------|
| Server | Node 22, Fastify 5, TypeScript, SQLite (`better-sqlite3`), Zod |
| Admin | Vue 3 (`<script setup>`), Vue Router, Tailwind CSS 4, TipTap (Richtext), Phosphor Icons |
| Extensions | TypeScript-Module im Ordner `extensions/` |

---

## Schnellstart

### Variante A: Installer im Terminal (empfohlen)

```bash
npx create-mediend meine-seite
```

Der Installer fragt nacheinander nach Projektordner, Website-Name, Port, Frontend-Domains (Live/Staging/Dev, optional), deinem Admin-Zugang (Passwort verdeckt) und ob Beispielseiten angelegt werden sollen. Danach erledigt er alles selbst: Projekt kopieren, Abhängigkeiten installieren, Backend bauen, Mediend installieren – und startet es auf Wunsch direkt im Browser.

Unbeaufsichtigt (z. B. für Deployments oder CI):

```bash
npx create-mediend meine-seite --config install.json --no-start
```

```json
{
  "site": { "name": "Meine Website", "frontends": [{ "name": "Live", "url": "https://www.example.com" }] },
  "port": 4000,
  "admin": { "name": "Ada Admin", "email": "ada@example.com", "password": "mindestens-10-zeichen" },
  "demoContent": true
}
```

> Solange `create-mediend` noch nicht auf npm veröffentlicht ist, geht dasselbe lokal aus diesem Repo:
> `node packages/create-mediend/index.mjs meine-seite`

### Variante B: Repo klonen + Browser-Wizard

Voraussetzung: **Node.js 22** oder neuer.

```bash
npm install
npm run dev
```

Das startet zwei Prozesse:

| Prozess | URL | Wofür |
|---------|-----|-------|
| Server | http://localhost:4000 | API + Delivery (Seiten als JSON) |
| Admin (Vite) | http://localhost:5173/admin/ | Backend-Oberfläche mit Hot Reload |

Beim ersten Start ist Mediend noch nicht installiert. In der Server-Konsole steht dann ein Link wie:

```
  Öffne den Installations-Wizard:
  http://localhost:5173/admin/install?token=Xy3…
```

Der Token schützt die Installation: Ohne ihn kann niemand, der die URL zufällig findet, sich selbst zum Admin machen. Er verfällt, sobald die Installation abgeschlossen ist. Für automatisierte Deployments kannst du ihn mit `MEDIEND_INSTALL_TOKEN` fest vorgeben – oder statt des Browsers die CLI nehmen: `npm run cli -- install`.

### Der Wizard (4 Schritte)

1. **System** – Token eingeben, Systemcheck (Node-Version, SQLite, Schreibrechte)
2. **Website** – Name und (optional) Frontend-URL
3. **Zugang** – erstes Admin-Konto
4. **Start** – optional Beispielseiten anlegen (empfohlen zum Ausprobieren)

Danach bist du direkt angemeldet.

> Mehrere Instanzen auf localhost (z. B. zwei Ports) stören sich nicht: Der Session-Cookie heißt `mediend_session_<PORT>`.

### Neu anfangen

Alle Daten liegen in `data/` (SQLite-Datenbank + Uploads). Zum Zurücksetzen Server stoppen und den Ordner löschen:

```bash
rm -rf data/
```

---

## Delivery-API – Inhalte abrufen

Jede veröffentlichte Seite ist unter `/page` + ihrem Pfad als JSON abrufbar. Pfade ergeben sich aus dem Seitenbaum; die **Startseite** hat den Pfad `/` (im Slug-Feld einfach `/` eingeben), ihre Unterseiten hängen direkt darunter (wie eine Site-Root in TYPO3).

```bash
curl http://localhost:4000/page                  # Startseite
curl http://localhost:4000/page/produkte         # Seite „Produkte“
curl http://localhost:4000/page/produkte/alpha   # Unterseite
```

Im JSON steht unter `page.path` der „schöne“ Pfad ohne `/page` (z. B. `/produkte`) – genau den nutzt dein Frontend für sein Routing.

Antwort (gekürzt):

```json
{
  "site": { "name": "Meine Website", "frontends": [{ "name": "Live", "url": "https://www.example.com" }] },
  "page": {
    "id": 2,
    "title": "Produkte",
    "path": "/produkte",
    "meta": { "seoTitle": "Produkte", "seoDescription": "", "noIndex": false, "ogImage": null },
    "breadcrumbs": [{ "id": 1, "title": "Startseite", "path": "/" }],
    "children": [{ "id": 3, "title": "Produkt Alpha", "path": "/produkte/produkt-alpha" }],
    "elements": [
      {
        "id": 4,
        "type": "text",
        "data": { "headline": "Unsere Produkte", "body": { "type": "doc", "content": [ … ] } }
      }
    ]
  },
  "navigation": [
    { "id": 2, "title": "Produkte", "path": "/produkte", "children": [ … ] },
    { "id": 5, "title": "Über uns", "path": "/ueber-uns", "children": [] }
  ]
}
```

Was der Server dabei für dich auflöst:

- **Bilder/Dateien** kommen als Objekt mit absoluter URL, Alt-Text, Maßen und MIME-Type.
- **Links auf Seiten** kommen mit aktuellem Pfad – verschiebst du eine Seite im Baum, stimmen alle Links automatisch.
- **Richtext** kommt als strukturiertes JSON (ProseMirror/TipTap-Format), nie als HTML. Dein Frontend entscheidet, wie es gerendert wird; eingeschleustes HTML/JavaScript ist dadurch ausgeschlossen.
- **Versteckte Elemente** und **Entwürfe** werden weggelassen.
- Groß-/Kleinschreibung und abschließender Slash sind egal (`/page/Produkte/` = `/page/produkte`).

### Mehrsprachigkeit

Sprachen legst du unter **Einstellungen → Sprachen** an; die erste ist die Standardsprache. Baum und Reihenfolge der Elemente teilen sich alle Sprachen (wie in TYPO3) – übersetzt werden Titel, Slug, SEO und die Inhalte der Elemente.

```bash
curl http://localhost:4000/page/en/products     # englische Fassung
```

Im Seiten-Editor schaltest du oben rechts zwischen den Sprachen um. Fehlt eine Übersetzung, wird (abschaltbar) die Standardsprache ausgeliefert. Jede Seitenantwort enthält `page.lang` und `page.alternates` (alle Sprachfassungen mit Pfad – für `hreflang`).

### Weiterleitungen

Wird eine Seite verschoben oder umbenannt, legt Mediend automatisch eine **301** von der alten URL an (auch pro Sprache). Die Weiterleitung zeigt auf die Seite, nicht auf einen Pfad – nach mehrfachem Verschieben entstehen also keine Ketten. Eigene Weiterleitungen pflegst du unter **Weiterleitungen**.

Ruft das Frontend eine alte URL ab, antwortet die API mit `301`/`302`, dem Header `X-Mediend-Redirect: <ziel>` und dem JSON `{ "redirect": { "from", "to", "status" } }`. Zeigt die Weiterleitung auf eine andere Seite, kommt zusätzlich `Location: /page/neuer-pfad` – ein Client, der Weiterleitungen folgt, bekommt also direkt das JSON der neuen Seite. Bei **externen** Zielen gibt es bewusst keinen `Location`-Header: Das Frontend liest das Ziel aus dem JSON und schickt den Browser dorthin, statt die fremde Adresse selbst abzurufen. Alle Weiterleitungen auf einmal (z. B. für `next.config.js`): `GET /api/delivery/redirects`.

### Sitemap & robots.txt

`GET /sitemap.xml` und `GET /robots.txt` – mit der Live-Domain aus den Frontends, Sprachvarianten (`hreflang`) und ohne Seiten mit noIndex. Für andere Umgebungen: `?frontend=Staging`. Den Inhalt der robots.txt pflegst du unter Einstellungen.

### Bilder in Wunschgröße

An jede Bild-URL lassen sich Parameter hängen:

```
/uploads/abc.jpg?w=800                     Breite 800
/uploads/abc.jpg?w=800&h=450&format=webp   Zuschnitt 16:9 als WebP
/uploads/abc.jpg?w=400&format=avif&q=70    AVIF mit Qualität 70
```

Zugeschnitten wird um den **Fokuspunkt**, den du in der Medienverwaltung per Klick ins Bild setzt (im JSON als `focus: { x, y }`). Varianten werden zwischengespeichert; Werte werden gerundet und begrenzt (max. 2560 px). Pro Bild bleiben höchstens 60 Varianten gespeichert (die ältesten weichen), und das Erzeugen neuer Varianten ist pro IP gedrosselt – wer immer dieselben Größen abruft, merkt davon nichts.

### Seiten planen

Unter **Eigenschaften → Zeitplan** legst du „Online ab“ und „Offline ab“ fest. Geprüft wird bei jedem Abruf – kein Cronjob nötig.

### Seiten nur in bestimmten Umgebungen

Unter **Eigenschaften → Umgebungen** beschränkst du eine Seite auf einzelne Frontends – z. B. „nur Staging“, um einen neuen Bereich erst dort zu testen. Das gilt auch für alle Unterseiten. Eine beschränkte Seite bekommt nur ein Frontend, das sich ausweist (`?env=Staging` oder Header `X-Mediend-Env: Staging`); für alle anderen existiert sie nicht (404, nicht in `navigation`, `routes` und Sitemap). Ändern darf das nur, wer veröffentlichen darf. Im Seitenbaum zeigt ein kleiner Globus die Beschränkung an.

> Der Umgebungsname ist kein Geheimnis: Wer ihn kennt, kann beschränkte Seiten und Elemente abrufen. Für wirklich Vertrauliches die Seite als Entwurf lassen oder die Auslieferung auf Tokens umstellen.

### Weitere Endpunkte

| Endpunkt | Inhalt |
|----------|--------|
| `GET /api/delivery/navigation` | Nur der Navigationsbaum |
| `GET /api/delivery/routes` | Alle abrufbaren Pfade aller Sprachen – praktisch für statische Generierung (Next/Nuxt/Astro) |
| `GET /api/delivery/redirects` | Alle Weiterleitungen |
| `GET /sitemap.xml`, `GET /robots.txt` | Automatisch erzeugt |
| `GET /api/delivery/pages/:id` | Seite per ID statt per Pfad |
| `GET /api/delivery/records/:typ` | Veröffentlichte Datensätze einer Sammlung, neueste zuerst (`?limit=50&offset=0`) |
| `GET /api/delivery/records/:typ/:id` | Ein Datensatz |

### Arbeitsstand, Veröffentlichen & Versionen

Speichern ändert immer nur den **Arbeitsstand**. Die Delivery-API liefert live den zuletzt **veröffentlichten** Stand – auch wenn an einer Live-Seite gerade gearbeitet wird:

- **Veröffentlichen** friert den Inhalt der Seite (Elemente samt Übersetzungen) als neue Version ein und schaltet ihn live. Der Status-Chip oben zeigt *Entwurf*, *Live* oder *Änderungen offen*; im Seitenbaum markiert ein Ring Seiten mit offenen Änderungen.
- **Verwerfen** setzt den Arbeitsstand auf den Live-Stand zurück.
- Der Tab **Versionen** listet jede Veröffentlichung (wer, wann, wie viele Elemente) zum Ansehen und **Wiederherstellen**. Wiederherstellen lädt eine Version in den Arbeitsstand – live geht sie erst mit „Veröffentlichen“. Ungesicherter Arbeitsstand wird vorher automatisch als *Sicherung* abgelegt.
- Titel, Slug, SEO und Position im Baum sind bewusst nicht versioniert – sie wirken sofort, weil sie Pfade und Navigation aller Seiten betreffen.

**Gleichzeitiges Bearbeiten:** Speichert jemand ein Element oder einen Datensatz, den du gerade offen hast, meldet Mediend das beim Speichern („… hat dieses Element gespeichert, während du es bearbeitet hast“) – du kannst dann deren Fassung laden oder deine bewusst darüberschreiben. Nichts wird mehr still überschrieben.

### Entwürfe & Vorschau

Entwürfe sind nur mit `?preview=1` **und** einem Preview-Token sichtbar:

```bash
curl -H "Authorization: Bearer mdt_…" "http://localhost:4000/page/kontakt?preview=1"
```

Tokens legst du im Backend unter **API** an (Typ „Delivery“ oder „Preview“). Der Klartext wird nur einmal angezeigt; gespeichert wird nur ein Hash.

Angemeldete Redakteure können Entwürfe im Browser direkt ansehen – der Button **JSON** im Seiten-Editor öffnet genau das.

### Öffentlich oder nur mit Token?

Standardmäßig sind veröffentlichte Seiten öffentlich abrufbar. Unter **Einstellungen** kannst du das abschalten; dann braucht jeder Request einen Token. Dort stellst du auch die erlaubten CORS-Origins ein.

### Mehrere Frontends (Live, Staging, Dev)

Unter **Einstellungen → Frontends** legst du per **+** beliebig viele Umgebungen an. Im Seiten-Editor öffnet **Ansehen** jede Seite direkt in der gewünschten Umgebung, und die Liste steht im JSON unter `site.frontends`. Mit „Aus Frontends übernehmen“ landen die Domains auch in der CORS-Liste.

---

## Das Backend benutzen

### Seitenbaum

- **Verschieben:** Seite ziehen und auf eine andere fallen lassen. Oberes Drittel = davor, Mitte = hinein, unteres Drittel = dahinter. Ganz unten erscheint beim Ziehen eine Zone „Auf oberste Ebene“.
- **Anlegen:** `+` an einer Seite (Unterseite) oder `Neu` oben. Typen: *Seite*, *Ordner* (nur Gruppierung, nicht abrufbar), *Link* (Weiterleitung).
- **Menü `…`:** Unterseite / Seite danach anlegen, duplizieren, veröffentlichen, JSON ansehen, löschen.
- Grüner Punkt = live, oranger Ring = Entwurf. Durchgestrichenes Auge = in Navigation versteckt.

Pfade werden beim Speichern/Verschieben geprüft: doppelte Pfade und Zyklen (Seite in eigene Unterseite) werden abgelehnt. Gibt es am Ziel schon eine Seite mit demselben Slug, wird er beim Verschieben automatisch eindeutig gemacht (`team` → `team-2`); der alte Pfad leitet weiter. Da die Delivery unter `/page/*` liegt, gibt es keine reservierten Slugs.

### Content-Elemente

Im Seiten-Editor unter **Inhalte**:

- **Element hinzufügen** öffnet die Typauswahl; zwischen zwei Elementen erscheint beim Überfahren ein `+` zum Einfügen an genau dieser Stelle.
- Klick auf ein Element klappt das Formular auf. Änderungen werden erst mit **Speichern** übernommen; ungespeicherte Elemente sind markiert, und beim Verlassen der Seite wirst du gewarnt.
- Sortieren per Griff (⋮⋮) oder Pfeilen, ausblenden per Auge.

#### Element-Einstellungen

Jedes Element hat neben **Inhalt** einen Tab **Einstellungen**:

| Einstellung | Wirkung |
|-------------|---------|
| Sichtbarkeit | Versteckte Elemente werden nicht ausgeliefert |
| Zeitraum (ab / bis) | Element erscheint bzw. verschwindet automatisch – geprüft bei jedem Abruf, kein Cronjob nötig. In der Vorschau (`?preview=1`) sieht man es trotzdem |
| Umgebungen | Nur in bestimmten Frontends (Live, Staging, Dev …, je nachdem was unter Einstellungen gepflegt ist). Das Frontend weist sich per `?env=Staging` oder Header `X-Mediend-Env: Staging` aus; Elemente ohne Beschränkung bekommt jeder |
| Sprungmarke | Erscheint im JSON als `anchor` (z. B. für `/seite#kontakt`) |

Im eingeklappten Element zeigen kleine Hinweise, ob es geplant, abgelaufen oder auf Umgebungen beschränkt ist.

### Elemente kopieren, einfügen & duplizieren

Jedes Element hat beim Hovern **Kopieren** und **Duplizieren**. Kopierte Elemente lassen sich auf derselben oder jeder anderen Seite einfügen – zwischen zwei Elementen (neben dem „+“) oder unten neben „Element hinzufügen“. Die Zwischenablage gilt auch über Browser-Tabs hinweg und bleibt erhalten, bis du sie leerst (×) – so kannst du ein Element mehrfach einfügen.

Kopiert wird der gespeicherte Stand inklusive Einstellungen, Sichtbarkeit, Übersetzungen und verschachtelter Elemente. Auf Live-Seiten landet die Kopie wie jede Änderung im Arbeitsstand und geht erst mit „Veröffentlichen“ live.

### Live-Vorschau & Inline-Bearbeitung

Unter **Vorschau** in der Navigation läuft dein Frontend groß in der Mitte (Live, Staging, Dev – oder das mitgelieferte Demo-Frontend unter `/demo`), links der Seitenbaum. Texte klickst du direkt an und tippst los, ganz ohne Popup. Ein Klick auf Bilder oder andere Bereiche öffnet das Element mit allen Feldern im Panel. Änderungen sammeln sich unten in einer Leiste:

- **Verwerfen**: setzt alle Änderungen zurück.
- **Speichern** (⌘S): bei einer Entwurfsseite bleibt die Seite Entwurf.
- **Speichern & veröffentlichen**: speichert alles und schaltet die Seite in einem Schritt live.
- **Live speichern**: ist die Seite schon live, sind die Änderungen damit sofort sichtbar.

Damit das klappt, bindet das Frontend ein kleines Skript ein und markiert seine Elemente und Textfelder:

```html
<script src="https://cms.example.com/bridge.js"></script>

<section data-mediend-element="42">
  <h2 data-mediend-field="headline">…</h2>
  <!-- Repeater: Index im Pfad -->
  <summary data-mediend-field="items.0.question">…</summary>
  <!-- Verschachtelte Elemente: Feld.<id>.data.<feld> -->
  <h2 data-mediend-field="left.k3j9x2.data.headline">…</h2>
  <!-- Richtext: Pfad zum Textknoten im TipTap-JSON -->
  <p><span data-mediend-field="body.content.0.content.0">…</span></p>
</section>

<script>
  // Ungespeicherte Änderungen aus dem Editor sofort anzeigen
  mediend.onUpdate((json) => render(json));
</script>
```

Inline bearbeitbar sind Text-, Mehrzeilig- und Richtext-Felder. Bei Richtext ändert man nur den vorhandenen Text: Absätze, Überschriften und Listenpunkte behalten ihre Struktur und Formatierung wie fett oder Links. Neue Absätze oder Listenpunkte legt man im Panel an. Der Nuxt-Beispiel-Renderer (`MediendRichText` mit `field`-Prop) und das Demo-Frontend setzen die Pfade automatisch.

Außerhalb des Editors tut das Skript nichts. Ohne Bridge funktioniert die Vorschau trotzdem, nur eben mit Neuladen. Das Frontend muss sich im Admin einrahmen lassen (kein `X-Frame-Options: DENY`).

Platz sparen: Die Hauptnavigation lässt sich auf Icons einklappen (Knopf neben dem Logo oder ⌘.). Die Breite des Seitenbaums ziehst du am Trenner zur Vorschau; Doppelklick setzt sie zurück.

### Datensätze (Sammlungen)

Für Inhalte ohne eigene Seite – News, Produkte, Teammitglieder, Kategorien, Footer-Texte – gibt es **Datensätze**. Eine Sammlung ist ein Inhaltstyp mit der Art *Datensatz*; angelegt wird sie unter **Datensätze → Sammlung anlegen** (oder unter Inhaltstypen).

- Einträge haben wie Seiten Arbeitsstand und Live-Stand (Speichern / Veröffentlichen / Verwerfen) und eine Konfliktwarnung.
- Per Feldtyp **Verweis** bindest du Einträge in Seiten-Elemente ein (z. B. Element „News-Liste“ mit Verweis auf mehrere News). In der Delivery kommen sie aufgelöst an, nur veröffentlichte:

```json
{ "type": "news-list", "data": { "items": [{ "id": 1, "type": "news", "title": "…", "publishedAt": "…", "data": { "title": "…", "teaser": "…" } }] } }
```

- Oder direkt abrufen: `GET /api/delivery/records/news` bzw. `/api/delivery/records/news/1`.
- Rechte: `records.edit` und `records.publish` (bestehende Rollen mit Seiten-Rechten haben sie automatisch bekommen).
- Datensätze sind (noch) einsprachig.

### Inhaltstypen

Inhaltstypen (= Bauplan eines Content-Elements oder Datensatzes) legst du unter **Typen** an. Verfügbare Feldtypen:

| Feld | Gespeichert als |
|------|-----------------|
| Text, Mehrzeilig | `string` |
| Richtext | TipTap-JSON |
| Zahl | `number` |
| Ja/Nein | `boolean` |
| Auswahl (einfach/mehrfach) | `string` / `string[]` |
| Datum | `"JJJJ-MM-TT"` |
| Link | `{ type: "page", pageId }` oder `{ type: "url", url }` |
| Datei | Medien-ID (in der Delivery: Objekt mit URL) |
| Repeater | Liste von Einträgen mit eigenen Unterfeldern |
| Elemente | Andere Content-Elemente verschachteln (z. B. Spalten); erlaubte Typen einstellbar, max. 3 Ebenen |
| Verweis | ID bzw. Liste von IDs eines Datensatz-Typs (in der Delivery: aufgelöste Einträge) |

Beim Installieren werden Starter-Typen angelegt: Hero, Text, Text & Bild, FAQ, Galerie, Zwei Spalten, Call to Action. Ein Typ, der noch auf Seiten verwendet wird, lässt sich nicht löschen.

Inhaltstypen lassen sich in **Gruppen** ordnen (z. B. Text, Medien, Slider) – einfach im Inhaltstyp eine bestehende Gruppe wählen oder eine neue eintippen. Der Dialog „Element hinzufügen“ zeigt die Gruppen als Filter.

### Benutzer & Rollen

Mitgelieferte Rollen:

| Rolle | Darf |
|-------|------|
| Administrator | alles (nicht änderbar, nicht löschbar) |
| Redaktion | Seiten anlegen, bearbeiten, veröffentlichen, löschen; Medien |
| Autor | Seiten anlegen und bearbeiten, Medien – **nicht** veröffentlichen oder löschen |

Eigene Rollen setzt du aus Einzelrechten zusammen. Niemand kann Rechte vergeben, die er selbst nicht hat, und der letzte aktive Administrator kann weder gelöscht noch herabgestuft werden.

**Seitenbereiche:** Eine Rolle lässt sich auf Teilbäume beschränken (wie DB-Mounts in TYPO3) – z. B. darf das Karriere-Team nur unter „/karriere“ arbeiten. Benutzer mit solchen Rollen sehen im Seitenbaum nur ihre Bereiche. Die Beschränkung gilt durchgängig: Sie können weder sich noch anderen eine Rolle mit größerem Bereich geben, keine Konten mit größerem Bereich verwalten, keine Preview-Tokens anlegen und fremde Entwürfe auch nicht über die Vorschau abrufen.

### Export & Import

Unter **Einstellungen → Export & Import** (oder per CLI) lassen sich alle Seiten, Inhalte, Übersetzungen, Inhaltstypen und Weiterleitungen als eine JSON-Datei sichern – auf Wunsch mit Dateien.

- **Hinzufügen:** hängt die importierten Seiten als Entwürfe unter eine Zielseite
- **Alles ersetzen:** z. B. um Staging nach Live zu übertragen

IDs werden neu vergeben; Seiten-Links und Bilder in den Inhalten werden automatisch umgeschrieben. Eine Importdatei gilt als nicht vertrauenswürdig: Alles darin läuft durch dieselben Prüfungen wie beim normalen Speichern (Felddefinitionen, Richtext-Whitelist, erlaubte Link-Schemata, Slugs).

```bash
npm run cli -- export sicherung.json --files
npm run cli -- import sicherung.json --replace
```

---

## Extensions

Im Backend unter **Extensions** gibt es zwei Bereiche:

- **Installiert** – alle gefundenen Extensions mit Schalter, Einstellungen und dem, was sie mitbringen (Inhaltstypen, Ereignisse, Routen, Rechte).
- **Eigene erstellen** – das Grundgerüst in drei Schritten: Titel eingeben, per Schalter wählen, womit sie startet (eigener Bereich im Backend mit eigenen Datensätzen, eigenes Content-Element, auf Ereignisse reagieren, Einstellungen), **„Extension anlegen“** drücken. Ordner und `extensions/<name>/index.ts` entstehen von selbst, die Extension ist **direkt installiert und eingeschaltet**; in der Entwicklung (`npm run dev`) startet der Server daraufhin neu und ihr Bereich erscheint im Menü. Der Baukasten bleibt bewusst klein – alles Weitere geht per Code, und am Ende der erzeugten Datei steht ein Spickzettel mit allen Möglichkeiten.
- **Deinstallieren** (Papierkorb-Symbol unter „Installiert“): Die Extension wird sofort abgeschaltet, ihr Ordner wandert nach `extensions/.papierkorb/` (zum Zurückholen einfach zurückschieben), ihre Einstellungen werden gelöscht. Inhalte, die ihre Typen verwenden, bleiben gespeichert.

  Weil Extensions mit vollen Rechten auf dem Server laufen, ist das Anlegen eng gefasst: nur für Administratoren, der Server erzeugt die Datei selbst aus den geprüften Angaben (Code aus dem Browser nimmt er nicht an), Vorhandenes wird nie überschrieben. In Produktion ist es ausgeschaltet, bis `MEDIEND_ALLOW_SCAFFOLD=true` gesetzt ist – dort gehört Code ins Deployment.

Eine Extension ist ein Ordner in `extensions/` mit einer `index.ts`:

```ts
import { defineExtension } from '@mediend/server/extension';

export default defineExtension({
  name: 'hallo-welt',
  title: 'Hallo Welt',
  version: '1.0.0',
  description: 'Zeigt alle Erweiterungspunkte.',

  // Erscheint im Backend automatisch als Formular
  settings: [{ key: 'gruss', label: 'Gruß', type: 'text' }],

  setup(ctx) {
    // 1. Auf Ereignisse reagieren
    ctx.on('page:afterPublish', ({ page, path }) => ctx.log.info(`${path} ist live`));

    // 2. Delivery-Antwort erweitern
    ctx.transform('delivery:page', (page) => ({ ...page, gruss: ctx.settings<{ gruss?: string }>().gruss }));

    // 3. Inhaltstyp aus Code (im Backend schreibgeschützt)
    ctx.registerContentType({
      key: 'zitat',
      name: 'Zitat',
      icon: 'Quotes',
      fields: [{ key: 'text', label: 'Zitat', type: 'textarea', required: true }],
    });

    // 4. Eigene Berechtigung + eigene API unter /api/ext/hallo-welt/…
    const perm = ctx.registerPermission('ping', 'Ping ausführen');
    ctx.routes((app, { guard }) => {
      app.get('/ping', { preHandler: guard(perm) }, async () => ({ pong: true }));
    });
  },
});
```

Von Hand abgelegte Extensions sind nach dem Serverstart **deaktiviert** und werden unter **Extensions → Installiert** eingeschaltet (über den Baukasten angelegte sind es sofort). Ein- und Ausschalten wirkt ohne Neustart. `setup()` läuft beim Start für jede gefundene Extension; registriere dort nur Hooks, Routen, Typen, Bereiche und Aufgaben.

### Was Extensions können

| Im Code | Wofür |
|---------|-------|
| `ctx.registerBackendModule({ key, label, icon, permission, view, actions })` | **Eigener Bereich im Backend**: Menüpunkt unter „Erweiterungen“. `view()` liefert Bausteine, die das Backend im eigenen Design darstellt – ganz ohne Frontend-Code |
| `ctx.registerBackendModule({ key, label, page: '/ui/index.html' })` + `ctx.serveFiles('ui')` | **Komplett eigene Backend-Seite** (eigenes HTML/JS aus `extensions/<name>/ui/`), im Backend eingebettet |
| `ctx.registerRecordType({ key, name, fields })` | **Eigene Datensätze** als Datenablage – erscheinen unter „Datensätze“ und in der Delivery-API |
| `ctx.registerContentType({ key, name, fields })` | Eigenes Content-Element |
| `ctx.content.pages / .elements / .records / .media` | Inhalte lesen und schreiben – mit denselben Prüfungen wie das Backend |
| `ctx.on('page:afterPublish', …)` | Auf Ereignisse reagieren (nachher) |
| `ctx.before('element:beforeSave', …)` | **Vorher eingreifen**: prüfen, mit `throw ctx.reject('Grund')` ablehnen oder Daten verändert zurückgeben |
| `ctx.transform('delivery:page', …)` | Ausgeliefertes JSON erweitern |
| `ctx.routes((app, { guard, pageAllowed }) => …)` | Eigene API unter `/api/ext/<name>/…` |
| `ctx.schedule({ key, label, everyMinutes, run })` | **Regelmäßige Aufgabe** – letzter Lauf und „Jetzt ausführen“ stehen unter „Installiert“ |
| `settings: [...]` + `ctx.settings()` | Einstellungsformular im Backend |
| `ctx.registerPermission(key, label)` | Eigenes Recht für Rollen |
| `ctx.db`, `ctx.log` | Datenbank (better-sqlite3) und Protokoll |

**Bausteine einer Modul-Ansicht** (`view()` gibt `{ title, description, blocks }` zurück):

```ts
ctx.registerBackendModule({
  key: 'abonnenten',
  label: 'Abonnenten',
  icon: 'Envelope',
  view: () => {
    const list = ctx.content.records.list('abonnent');
    return {
      title: 'Abonnenten',
      blocks: [
        { type: 'stats', items: [{ label: 'Gesamt', value: list.length }] },
        { type: 'text', text: 'Hinweis für die Redaktion', tone: 'info' },          // info | success | warning
        {
          type: 'table',
          columns: [{ key: 'email', label: 'E-Mail' }],
          rows: list.map((r) => ({ id: r.id, email: String(r.data.email) })),
          rowActions: [{ action: 'entfernen', label: 'Entfernen', danger: true, confirm: 'Wirklich entfernen?' }],
        },
        { type: 'form', title: 'Neu', action: 'anlegen', fields: [{ key: 'email', label: 'E-Mail', type: 'text', required: true }] },
        { type: 'actions', items: [{ action: 'export', label: 'Exportieren', primary: true }] },
      ],
    };
  },
  // Formulare und Knöpfe: Werte sind bereits gegen die Felder geprüft; die Rückgabe wird als Meldung gezeigt
  actions: {
    anlegen: ({ values, user }) => {
      if (!String(values.email).includes('@')) throw ctx.reject('Das ist keine E-Mail-Adresse.');
      ctx.content.records.create('abonnent', values, { publish: true, userId: user.id });
      return { message: 'Hinzugefügt' };
    },
    entfernen: ({ row }) => void ctx.content.records.delete(Number(row)),
  },
});
```

Formularfelder sind dieselben wie bei Inhaltstypen (Text, Richtext, Zahl, Auswahl, Datum, Link, Medien, Datensatz-Verweis, Repeater …).

**Ereignisse (nachher):** `page:afterCreate`, `page:afterUpdate`, `page:afterPublish`, `page:afterUnpublish`, `page:afterMove`, `page:afterDelete`, `element:afterSave`, `element:afterDelete`, `media:afterUpload`
**Vorher-Ereignisse:** `element:beforeSave`, `record:beforeSave` (dürfen Daten verändern), `page:beforePublish`, `page:beforeDelete` (dürfen ablehnen). Programmierfehler in einem Handler werden protokolliert und blockieren die Redaktion nicht – nur `ctx.reject(…)` lehnt ab.
**Transforms:** `delivery:page`, `delivery:navigation`

Mitgeliefert:

- **`webhooks`** – schickt bei Veröffentlichung/Änderung einen HMAC-signierten POST an eine URL, z. B. einen Deploy-Hook von Vercel oder Netlify.
- **`reading-time`** – ergänzt jede Seite um `readingTime`, bringt den Inhaltstyp „Zitat“ und die Route `/api/ext/reading-time/stats` mit.

---

## Verwaltung per CLI

```bash
npm run cli -- install            # Installation im Terminal (Alternative zum Browser-Wizard)
npm run cli -- create-user        # Benutzer anlegen
npm run cli -- reset-password     # Passwort zurücksetzen & Konto entsperren (z. B. wenn du dich ausgesperrt hast)
npm run cli -- status             # Zustand anzeigen
```

Einstellungen wie Port oder öffentliche URL können in einer `.env` im Projektordner stehen; sie wird beim Start automatisch geladen.

## Installer an Kollegen weitergeben (ohne npm-Veröffentlichung)

```bash
npm run pack:installer        # erzeugt create-mediend-<version>.tgz im Projektordner
```

Diese eine Datei verschicken. Der Empfänger braucht nur Node.js 22+ und Internet für die Abhängigkeiten:

```bash
npx ./create-mediend-0.1.0.tgz meine-seite
```

## create-mediend auf npm veröffentlichen

Das Paket liegt in `packages/create-mediend`. Beim Veröffentlichen kopiert ein `prepack`-Skript das aktuelle Projekt als Vorlage hinein:

```bash
cd packages/create-mediend
npm login
npm publish            # danach: npx create-mediend … bzw. npm create mediend@latest
```

Vorher Name/Version in `packages/create-mediend/package.json` prüfen – `create-mediend` muss auf npm noch frei sein.

## Produktion

```bash
npm install
npm run build        # baut das Admin nach admin/dist
NODE_ENV=production HOST=0.0.0.0 PORT=4000 npm start
```

Dann liefert ein einziger Prozess alles aus: Admin unter `/admin/`, Seiten-JSON unter `/page/…`, API unter `/api/`, Dateien unter `/uploads/`.

Betreibe Mediend hinter einem Reverse Proxy mit HTTPS (Caddy, nginx, Traefik) und setze `MEDIEND_TRUST_PROXY=true`, damit Cookies als `Secure` markiert und Client-IPs korrekt erkannt werden. Läuft der Proxy auf demselben Rechner, lass `HOST=127.0.0.1` – dann ist der Port von außen gar nicht erreichbar.

`MEDIEND_TRUST_PROXY=true` glaubt den `X-Forwarded-*`-Headern nur von Proxys auf demselben Rechner oder im privaten Netz (Loopback, 10.x, 172.16–31.x, 192.168.x). Steht dein Proxy woanders, trag seine Adresse(n) ein, z. B. `MEDIEND_TRUST_PROXY=203.0.113.10`. Clients aus dem Internet können ihre IP oder den Hostnamen so nicht fälschen.

### Umgebungsvariablen

| Variable | Standard | Bedeutung |
|----------|----------|-----------|
| `PORT` | `4000` | Port des Servers |
| `HOST` | `127.0.0.1` | Bind-Adresse (bewusst nur lokal; für Server `0.0.0.0`) |
| `MEDIEND_DATA_DIR` | `./data` | SQLite-Datei + Uploads |
| `MEDIEND_EXTENSIONS_DIR` | `./extensions` | Extension-Ordner |
| `MEDIEND_TRUST_PROXY` | `false` | Hinter Reverse Proxy auf `true` (lokale/private Proxys) oder eine Liste von Proxy-Adressen/-Netzen |
| `MEDIEND_INSTALL_TOKEN` | zufällig | Fester Token für den Wizard |
| `MEDIEND_ALLOW_SCAFFOLD` | Entwicklung: an, Produktion: aus | Darf das Backend das Grundgerüst neuer Extensions im Extension-Ordner anlegen? (`true`/`false`) |
| `MEDIEND_PUBLIC_URL` | – | Öffentliche URL des Backends, z. B. `https://cms.example.com`. Basis für absolute Medien-URLs – in Produktion setzen |
| `MEDIEND_COOKIE_NAME` | `mediend_session_<PORT>` | Name des Session-Cookies |
| `LOG_LEVEL` | `info` | `debug`, `warn`, … |

### Backup

Alles Relevante liegt in `MEDIEND_DATA_DIR`. Für ein konsistentes Backup im laufenden Betrieb:

```bash
sqlite3 data/mediend.sqlite ".backup 'backup.sqlite'" && tar czf uploads.tgz data/uploads
```

---

## Sicherheit – was eingebaut ist

- **Passwörter** mit scrypt gehasht; mind. 10 Zeichen. Konto wird nach 5 Fehlversuchen 15 Minuten gesperrt (Zähler atomar, auch bei parallelen Anfragen); Login ist zusätzlich rate-limitiert. Unbekannte E-Mails, falsche Passwörter und gesperrte Konten bekommen dieselbe Antwort in derselben Zeit – man kann nicht herausfinden, welche Konten existieren.
- **Sessions** als zufälliger Token in einem `httpOnly`, `SameSite=Strict`-Cookie (über HTTPS mit `__Host-`-Präfix, damit keine Nachbar-Subdomain ein Cookie unterschieben kann); in der Datenbank liegt nur der SHA-256-Hash. Ablauf nach 12 h Inaktivität bzw. spätestens 7 Tagen. Passwortwechsel beendet alle anderen Sessions.
- **CSRF-Schutz:** Zustandsändernde Admin-Requests brauchen den Header `X-Requested-With: mediend`, den fremde Seiten ohne CORS-Freigabe nicht setzen können.
- **Rechte** werden serverseitig bei jedem Request geprüft; Schutz gegen Rechteausweitung (siehe Rollen). Was öffentlich sichtbar wird, entscheidet nur, wer veröffentlichen darf – auch Umwandeln in Ordner oder Verschieben veröffentlichter Seiten in andere Bereiche. Preview-Tokens (zeigen Entwürfe) gibt es nur mit Leserecht auf Seiten.
- **Caching:** Antworten mit Token oder Session sind `private, no-store` mit `Vary: Authorization, Cookie` – nichts Geschütztes landet in einem CDN.
- **Geheime Extension-Einstellungen** (z. B. Webhook-Secret) verlassen den Server nie im Klartext („secret“ gibt es nur für Felder der obersten Ebene). In eigenen Routen filtert `pageAllowed(req, pageId)` nach den Seitenbereichen des Benutzers.
- **Eingaben** werden mit Zod bzw. gegen die Felddefinitionen validiert; unbekannte Felder werden verworfen. Richtext wird gegen eine Whitelist neu aufgebaut, `javascript:`-Links fliegen raus.
- **Uploads:** Dateityp wird an den Bytes erkannt, nicht an der Endung. Erlaubt: JPG, PNG, GIF, WebP, AVIF, PDF, MP4. SVG ist bewusst gesperrt. Zufällige Dateinamen, `nosniff`-Header. Bilder über 50 Megapixel werden abgelehnt (Dekompressionsbomben); Bild-Varianten sind in Anzahl, Tempo und Parallelität begrenzt.
- **Live-Vorschau:** Der Vorschau-Rahmen läuft in einer Sandbox und kann das Backend-Fenster nicht umleiten; Links zu fremden Adressen werden im Editor nicht geöffnet. Wichtig zu wissen: Das eingestellte Frontend ist für die Vorschau vertrauenswürdig – Skripte dort sehen die Entwürfe der geöffneten Seite und können Texte ändern (nicht veröffentlichen). Trag also nur Frontends ein, die du kontrollierst. Die Bridge im Frontend nimmt Inhalte nur vom Editor des Backends an, von dem `bridge.js` geladen wurde, und schickt Eingaben nur dorthin. Bettet eine fremde Website dein Frontend ein, bleibt die Bridge passiv. Liegt der Editor unter einer anderen Adresse als das Skript: `<script src="/bridge.js" data-admin-origin="https://cms.example.com">`.
- **Import:** Importdateien werden wie Benutzereingaben geprüft und gesäubert – nichts gelangt ungeprüft in die Datenbank.
- **Export & Import** betreffen alle Inhalte und brauchen deshalb alle zugehörigen Rechte und einen uneingeschränkten Seitenbereich.
- **IDs werden nie neu vergeben** (auch nicht nach dem Löschen). Alte Verweise – in veröffentlichten Versionen, auf Bilder, in Seitenbereichen von Rollen – können so nie auf ein fremdes, neueres Objekt zeigen.
- **Admin-API nur für Angemeldete:** Anfragen ohne Sitzung werden abgewiesen, bevor ihr Inhalt überhaupt eingelesen wird.
- **Live heißt live:** Eine veröffentlichte Seite in einen Link umwandeln (oder zurück) und das Ziel eines veröffentlichten Links ändern darf nur, wer veröffentlichen darf. Eine veröffentlichte Seite hat immer eine eingefrorene Version – ihre Arbeitskopie ist nie versehentlich öffentlich.
- **Auslieferung prüft die Feldart:** Ändert sich die Art eines Feldes, bekommen Frontends nie einen Wert der alten Art (z. B. einen rohen String, wo Richtext erwartet wird). Verweise zwischen Datensätzen werden pro Antwort begrenzt aufgelöst.
- **HTTP-Header** via Helmet (CSP, `frame-ancestors 'none'` …). CORS nur für die Delivery-API, nie für das Admin-API.
- **Installations-Wizard** nur mit Token aus der Server-Konsole und nur einmal ausführbar.
- **Audit-Log** für Logins, Sperren, Änderungen an Seiten, Benutzern, Rollen, Tokens und Extensions.

---

## Entwicklung

```bash
npm run dev         # Server + Admin mit Hot Reload
npm test            # Server-Tests (Vitest)
npm run typecheck   # TypeScript für Server und Admin
```

Projektstruktur:

```
server/
  src/
    app.ts              Fastify-App, Sicherheit, Routing
    content/            Seitenbaum, Elemente, Felder, Richtext, Medien, Delivery
    auth/               Sessions, Rechte, Guards
    extensions/         Extension-Manager + öffentliches SDK
    routes/             HTTP-Endpunkte
    db/                 SQLite-Verbindung + Migrationen
  test/                 API-Tests
admin/
  src/
    views/              Seiten des Backends
    components/         Seitenbaum, Editor, Feld-Eingaben, UI-Bausteine
    styles/             Tailwind-Theme + Design-Tokens
extensions/             webhooks, reading-time
data/                   SQLite + Uploads (nicht im Git)
```

### Design

Eigenes Designsystem auf Tailwind-Basis, definiert in `admin/src/styles/tokens.css` (Farben, Schatten, Dark Mode) und `main.css` (Tailwind-Theme + wenige Bausteine wie `.btn`, `.input`, `.card`):

- Neutrale, ruhige Flächen; die Primärfarbe (`brand`) nur für Aktionen, Auswahl und Fokus
- Schwebende Arbeitsfläche auf hellgrauem Rahmen, großzügige Typografie, ⌘K-Spotlight-Suche
- Schriften: Geist (UI) und Geist Mono (Pfade, Schlüssel) – lokal eingebunden, kein Google-Fonts-Request
- Dark Mode automatisch oder per Schalter im Benutzermenü
- **Primärfarbe wählbar** unter Einstellungen (16 Paletten im Tailwind-Stil, gilt für alle Benutzer, auch im Dark Mode). Der Status „live“ bleibt immer grün.
- **Eigenes Logo & Favicon** unter Einstellungen → Logo & Favicon (Bild aus der Medienverwaltung). Das Logo erscheint in der Navigation und auf der Anmeldeseite, das Favicon im Browser-Tab und in der eingeklappten Navigation. Ohne Auswahl – oder wenn die Datei gelöscht wurde – gilt das Mediend-Zeichen. SVG ist als Upload gesperrt, also PNG/WebP verwenden.

---

## Stand

| Bereich | Status |
|---------|--------|
| Server-API, Delivery, Rechte, Extensions | ✅ fertig, durch Tests abgedeckt |
| Installations-Wizard, Login | ✅ |
| Seitenbaum (Drag & Drop) & Seiten-Editor (Inhalte, Eigenschaften, SEO) | ✅ |
| Admin-Ansichten: Übersicht, Inhaltstypen-Baukasten, Medien, Benutzer, Rollen, API-Zugriff, Extensions, Verlauf, Einstellungen, Konto | ✅ |
| ⌘K-Spotlight-Suche, Inhaltsvorschau der Elemente, mehrere Frontends | ✅ |
| Mehrsprachigkeit, Live-Vorschau, verschachtelte Elemente, Weiterleitungen, Sitemap/robots, Bild-Varianten, Seiten planen, Seitenrechte, Export/Import, Typ-Gruppen | ✅ |
| Arbeitsstand vs. Live, Versionen & Wiederherstellen, Konflikterkennung, Datensätze mit Verweis-Feld | ✅ |

Noch nicht drin (gute nächste Schritte): „Passwort vergessen“ per E-Mail und 2FA, Docker-Image & automatische Backups, TypeScript-Typen fürs Frontend aus den Inhaltstypen, mehrsprachige Datensätze, Freigabe-Workflow, mehrere Sites pro Installation.
