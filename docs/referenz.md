# Elysium CMS – ausführliche Referenz (Deutsch)

> Installation, Überblick und Einstieg stehen in der [README](../README.md) (Englisch). Diese Seite beschreibt
> Delivery-API, Backend, Extensions, Betrieb und Sicherheit im Detail. Für Redakteure gibt es zusätzlich die
> Dokumentation im Backend (unter „Infos“, in acht Sprachen).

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

Sprachen legst du unter **Einstellungen → Sprachen** an; die erste ist die Standardsprache. Baum und Reihenfolge der Elemente teilen sich alle Sprachen (wie in TYPO3) – übersetzt werden Titel, Slug, SEO und die Inhalte der Elemente. Pfade sind in jeder Sprache eindeutig; eine Seite ohne Übersetzung belegt dort den Pfad mit ihrem Slug der Standardsprache. Eine Adresse, die in einer Sprache schon belegt ist, wird deshalb abgelehnt – neue Seiten mit automatischem Slug weichen aus („produkte-2“).

```bash
curl http://localhost:4000/page/en/products     # englische Fassung
```

**Elemente nur in bestimmten Sprachen:** Jedes Element lässt sich auf Sprachen beschränken (Reiter „Einstellungen“ am Element → „Sprachen“), z. B. wenn etwas in einem Land nicht erscheinen darf oder nur dort. In einer Übersetzung geht es direkt am Element: „…“ → „In English ausblenden“. Die Delivery-API lässt solche Elemente in den anderen Sprachen weg.

**Mit KI übersetzen** (Seiten-Assistent eingeschaltet): In einer Übersetzung steht über den Inhalten „Mit KI übersetzen“ – Titel, Adresse (Slug), Navigationstitel, SEO-Angaben und alle Elemente auf einmal. Jedes Element hat denselben Knopf für sich allein, und im Reiter „Eigenschaften“ füllt er nur Titel, Adresse, Navigationstitel und SEO-Angaben ins Formular (gespeichert wird von Hand). Die Adresse einer schon veröffentlichten Übersetzung ändert die KI beim Übersetzen der Seite nicht. Alle Seiten auf einmal: im Seitenbaum über „…“ → „Alle Seiten übersetzen“.

**Veraltete Übersetzungen:** Elysium CMS merkt sich beim Speichern einer Element-Übersetzung, aus welchem Original sie entstand. Ändert sich der Inhalt des Originals später, zeigt die Übersetzung am Element „Original geändert“ (auch in der Sprach-Auswahl und als Zahl über den Inhalten). Neu übersetzen oder mit „Passt noch“ bestätigen setzt den Hinweis zurück; geänderte Einstellungen eines Elements zählen nicht.

**Alle veröffentlichen:** Im Seitenbaum über „…“ → „Alle veröffentlichen“ gehen alle Seiten mit offenen Änderungen (im eigenen Bereich) auf einmal online, Übersetzungs-Entwürfe auf Wunsch mit. Seiten mit festem Termin – „online ab“ oder in einer geplanten Veröffentlichung – bleiben unberührt (`GET`/`POST /api/admin/pages/publish-all`).

Die gewählte Sprache bleibt beim Wechsel der Seite erhalten. Im Seiten-Editor wählst du oben rechts die Sprache (eine Auswahlliste, die zu jeder Sprache sagt, wie weit sie ist). Sind die KI-Funktionen eingeschaltet, steht in jeder Übersetzung über den Inhalten „Mit KI übersetzen“. Fehlt eine Übersetzung, wird (abschaltbar) die Standardsprache ausgeliefert – ebenso, solange die Übersetzung der Seite noch ein Entwurf ist: Übersetzte Element-Texte erscheinen erst, wenn die Übersetzung der Seite veröffentlicht ist. Jede Seitenantwort enthält `page.lang` und `page.alternates` (alle Sprachfassungen mit Pfad – für `hreflang`).

### Weiterleitungen

Wird eine Seite verschoben oder umbenannt, legt Elysium CMS automatisch eine **301** von der alten URL an (auch pro Sprache). Die Weiterleitung zeigt auf die Seite, nicht auf einen Pfad – nach mehrfachem Verschieben entstehen also keine Ketten. Eigene Weiterleitungen pflegst du unter **Weiterleitungen**.

Ruft das Frontend eine alte URL ab, antwortet die API mit `301`/`302`, dem Header `X-Elysium-Redirect: <ziel>` und dem JSON `{ "redirect": { "from", "to", "status" } }`. Zeigt die Weiterleitung auf eine andere Seite, kommt zusätzlich `Location: /page/neuer-pfad` – ein Client, der Weiterleitungen folgt, bekommt also direkt das JSON der neuen Seite. Bei **externen** Zielen gibt es bewusst keinen `Location`-Header: Das Frontend liest das Ziel aus dem JSON und schickt den Browser dorthin, statt die fremde Adresse selbst abzurufen. Alle Weiterleitungen auf einmal (z. B. für `next.config.js`): `GET /api/delivery/redirects`.

### Sitemap & robots.txt

`GET /sitemap.xml` und `GET /robots.txt` – mit der Live-Domain aus den Frontends, Sprachvarianten (`hreflang`) und ohne Seiten mit noIndex. Für andere Umgebungen: `?frontend=Staging`. Beide Dateien sind öffentlich und nennen dann die Adresse dieser Website – eine Staging-Adresse, die geheim bleiben soll, trägst du deshalb nicht als Frontend ein. Den Inhalt der robots.txt pflegst du unter Einstellungen.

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

Unter **Eigenschaften → Umgebungen** beschränkst du eine Seite auf einzelne Frontends – z. B. „nur Staging“, um einen neuen Bereich erst dort zu testen. Das gilt auch für alle Unterseiten. Eine beschränkte Seite bekommt nur ein Frontend, das sich ausweist (`?env=Staging` oder Header `X-Elysium-Env: Staging`); für alle anderen existiert sie nicht (404, nicht in `navigation`, `routes` und Sitemap). Ändern darf das nur, wer veröffentlichen darf. Im Seitenbaum zeigt ein kleiner Globus die Beschränkung an.

> Der Umgebungsname ist kein Geheimnis: Wer ihn kennt, kann beschränkte Seiten und Elemente abrufen. Für wirklich Vertrauliches die Seite als Entwurf lassen oder die Auslieferung auf Tokens umstellen.

### Suche

`GET /api/delivery/search?q=werkstatt leihwagen` durchsucht Titel und Texte aller Seiten und Datensätze, die gerade ausgeliefert werden – also nur Veröffentlichtes, in der gewünschten Sprache (`&lang=en`) und Umgebung. Jeder Begriff muss vorkommen, Groß-/Kleinschreibung ist egal, Treffer im Titel stehen oben (`&limit=` bis 50).

```json
{ "query": "werkstatt", "total": 1, "results": [
  { "kind": "page", "id": 6, "title": "Kontakt", "path": "/kontakt", "lang": "de", "snippet": "… Unser Werkstatt-Service: schnell, fair, mit Leihwagen …", "score": 3 }
] }
```

Datensätze kommen als `{ "kind": "record", "type": "news", "id": 12, … }`. Einen eigenen Suchindex gibt es nicht – die Suche liest direkt den ausgelieferten Stand und ist damit immer aktuell.

Im Backend sucht die Befehlspalette (**⌘K**) genauso: neben Seitentiteln auch in den Texten der Seiten (Arbeitsstand), in Datensätzen und Dateien – mit Textausschnitt um die Fundstelle.

### Zwischenspeichern (ETag & CDN)

Öffentliche Antworten der Delivery-API tragen ein **ETag**. Wer die aktuelle Fassung schon hat – Browser, CDN, Build-Werkzeug –, bekommt auf die Nachfrage (`If-None-Match`) nur `304 Not Modified` statt noch einmal das ganze JSON. Das passiert von selbst; Browser machen es ohne Zutun.

Steht ein CDN oder Proxy vor Elysium CMS, lässt sich unter **Einstellungen → Auslieferung → Zwischenspeichern in CDNs** eine Dauer wählen (1 Minute bis 1 Stunde). Dann antworten CDNs so lange aus ihrem Speicher und frischen im Hintergrund auf (`s-maxage` + `stale-while-revalidate`) – Änderungen kommen dort entsprechend später an. Antworten, die von einem Token, der Anmeldung oder `?preview=1` abhängen, werden nie zwischengespeichert. Das wirkt nur, wenn `ELYSIUM_PUBLIC_URL` gesetzt ist: Ohne feste Adresse stammen die Medien-URLs in den Antworten aus dem Host-Header der Anfrage – so etwas darf kein CDN für alle festhalten.

### TypeScript-Typen & Gerüst je Framework

`GET /api/delivery/types.ts` liefert eine fertige Typ-Datei für alles, was die Delivery-API ausgibt – erzeugt aus deinen Inhaltstypen (im Backend: **Inhaltstypen → TypeScript-Typen**):

```bash
curl http://localhost:4000/api/delivery/types.ts > types/elysium.ts
```

```ts
import type { ElysiumPageResponse, ElysiumElement } from '~/types/elysium';

const { page } = await $fetch<ElysiumPageResponse>('/page/produkte');
function render(el: ElysiumElement) {
  if (el.type === 'text-image') el.data.image?.url; // data hat genau die Felder dieses Typs
}
```

Jeder Inhaltstyp bekommt ein Interface (`TextImageData`), Auswahlfelder werden zu ihren erlaubten Werten (`"left" | "right" | null`), Datensätze zu `ElysiumRecord<'news'>`. Nach Änderungen an den Inhaltstypen einfach neu abrufen.

Für einen neuen Elementtyp gibt es im Backend außerdem **Inhaltstyp → Frontend-Gerüst**: eine Komponente als Startpunkt, in der schon alle Felder angebunden sind – samt der Pfade für die Inline-Bearbeitung in der Vorschau. Aufbau und Gestaltung machst du danach selbst. Das Gerüst entsteht für das Framework deines Frontends (Nuxt, Next.js, React, Vue oder Angular): Welches das ist, steht unter **Einstellungen → Frontends → Framework** (der Installer trägt es ein, wenn du eine Vorlage wählst); im Fenster des Gerüsts lässt es sich für einen Blick umstellen. Das Fenster nennt auch den Ordner, in den die Datei in der [Website-Vorlage](#website-vorlagen) gehört. Per API: `GET /api/admin/content-types/:key/component?framework=react` (ohne `framework`: das aus den Einstellungen).

### Website-Vorlagen

Im Projekt liegen unter `starters/` fünf fertige Websites, die alle Seiten, die Navigation und jedes Element einer frischen Installation darstellen und mit „Visuell bearbeiten“ zusammenspielen:

| Ordner | Gebaut mit | Gerendert |
|--------|-----------|-----------|
| `starters/nuxt` | Nuxt (Vue) | auf dem Server |
| `starters/next` | Next.js (React) | auf dem Server |
| `starters/react` | React + Vite | im Browser |
| `starters/vue` | Vue + Vite | im Browser |
| `starters/angular` | Angular | im Browser |

Der Installer fragt danach („Soll ich eine fertige Website mit anlegen?“, unbeaufsichtigt `"starter": "nuxt"` in der Konfigurationsdatei) und legt die gewählte Vorlage neben dem Projekt an: im Ordner `<projekt>-frontend`, mit der Adresse dieses CMS in ihrer `.env`, einem festen Port für `npm run dev` und im CMS als Frontend „Dev“ eingetragen. Später oder für eine bestehende Installation: Ordner herauskopieren, `env.example` nach `.env` kopieren und die Adresse des CMS eintragen, `npm install`, `npm run dev` – und die Adresse der Website unter **Einstellungen → Frontends** eintragen.

Alle fünf teilen sich denselben Kern, unabhängig vom Framework:

- `elysium/core.ts` – Seiten laden (`loadPage`: Seite, Weiterleitung, „nicht gefunden“ oder „CMS nicht erreichbar“ – dafür senden die auf dem Server gerenderten Vorlagen einen Fehlerstatus statt 404; fremde Ziele nur als Weiterleitung für den Browser), Adressen prüfen (`safeUrl`), Bilder in Wunschgröße (`imageAttrs`), Richtext als Baum erlaubter Tags (`richText` – nie `innerHTML`), Vorschau anbinden (`connectEditor`), Live-Updates (`onLiveChange`), Statistiken (`trackVisits`), Formulare abschicken (`submitForm`).
- `types/elysium.ts` – die Typen deiner Inhaltstypen. `npm run types` holt sie neu aus dem CMS.
- `assets/main.css` – das Aussehen: Farben und Schriften oben in `:root`, darunter ein Abschnitt je Element.

Einen Inhaltstyp ohne eigene Komponente stellt die Vorlage automatisch dar (`Generic`). Für ein eigenes Aussehen: Gerüst im Backend erzeugen (siehe oben), in den genannten Ordner legen und in der Zuordnung (`Elements`) unter dem Schlüssel des Typs eintragen.

Die im Browser gerenderten Vorlagen (React, Vue, Angular) können für eine unbekannte Adresse keinen HTTP-Status 404 senden und liefern Suchmaschinen erst nach dem Laden Inhalte – wo das zählt, nimm Nuxt oder Next.js.

Für die Entwicklung an Elysium CMS selbst: Die geteilten Dateien liegen einmal unter `starters/_shared`; `node scripts/sync-starters.mjs` kopiert sie in jede Vorlage (`--check` meldet Abweichungen, ein Test prüft dasselbe). Die mitgelieferte Typ-Datei entspricht einer frischen Installation mit eingeschalteter Extension „Formulare“ – nach Änderungen an den Start-Inhaltstypen: `UPDATE_STARTERS=1 npx vitest run test/starters.test.ts` in `server/`, danach abgleichen.

### Webhooks

Unter **API-Zugriff → Webhooks** trägst du Adressen ein, bei denen sich Elysium CMS meldet, sobald etwas passiert – typisch: der Build-Hook des Hosters bei „Seite veröffentlicht“. Auswählbar sind dieselben Ereignisse, auf die auch Extensions reagieren können (Seite veröffentlicht/zurückgezogen/angelegt/geändert/verschoben/gelöscht, Element gespeichert/gelöscht, Datei hochgeladen).

```http
POST https://api.example.com/build-hook
X-Elysium-Event: page:afterPublish
X-Elysium-Signature: sha256=<HMAC-SHA256 des Nachrichtentexts mit dem Geheimnis des Webhooks>

{ "event": "page:afterPublish", "sentAt": "2026-12-02T06:48:56.000Z",
  "data": { "page": { "id": 6, "title": "Kontakt", "slug": "kontakt", "kind": "page", "status": "published" }, "path": "/kontakt" } }
```

Zugestellt wird im Hintergrund – das Speichern im Backend wartet nicht darauf. Antwortet der Empfänger nicht oder mit einem Serverfehler, versucht Elysium CMS es noch zweimal (nach 2 und 15 Sekunden); Weiterleitungen werden nicht verfolgt. **Testnachricht senden** schickt sofort ein `ping`, das **Zustellprotokoll** zeigt die letzten 50 Nachrichten je Webhook mit Ergebnis und Dauer. Anlegen dürfen Webhooks nur Benutzer mit dem Recht „Einstellungen verwalten“.

### KI-Agenten (MCP)

Elysium CMS ist selbst ein Werkzeug für KI-Agenten: Über das [Model Context Protocol](https://modelcontextprotocol.io) lesen und pflegen Claude, Cursor oder eigene Agenten Seiten, Elemente, Datensätze, Alt-Texte und Übersetzungen.

1. Unter **API-Zugriff** einen Token vom Typ **Agent** (oder **Agent · nur lesen**) anlegen.
2. Im Agenten als MCP-Server vom Typ „HTTP“ eintragen – Adresse `https://cms.example.com/api/mcp`, Header `Authorization: Bearer mdt_…`. In Claude Code:

```bash
claude mcp add --transport http elysium https://cms.example.com/api/mcp \
  --header "Authorization: Bearer mdt_…"
```

Ein Agent-Token handelt **als das Konto, das ihn angelegt hat** – mit dessen heutigen Rechten und Seitenbereichen, nicht mehr. Wird dem Konto ein Recht entzogen, verliert es der Agent im selben Moment; ist das Konto deaktiviert oder gelöscht, gilt der Token nicht mehr. Ändert die Person ihr Passwort, schaltet sie die Authenticator-App ein, entfernt sie einen Passkey oder wird ihr Passwort bzw. Anmeldeschutz zurückgesetzt, wird der Token widerrufen (siehe „Tokens und Kontoschutz“). Jedes Werkzeug ruft intern dieselbe Route auf wie die Oberfläche, es gelten also dieselben Regeln: Änderungen landen im Arbeitsstand und sind erst nach `publish_page` live, Gelöschtes liegt im Papierkorb, und im Verlauf steht bei jeder Aktion „über Agent-Token …“. Benutzer, Rollen, Tokens und Einstellungen sind für Agenten nicht erreichbar.

Werkzeuge: `site_info`, `list_pages`, `get_page`, `list_content_types`, `search`, `list_records`, `get_record`, `list_media`, `get_page_translation` (lesen) · `create_page`, `update_page`, `move_page`, `publish_page`, `unpublish_page`, `delete_page`, `add_element`, `update_element`, `move_element`, `delete_element`, `create_record`, `update_record`, `publish_record`, `unpublish_record`, `delete_record`, `update_media`, `set_page_translation`, `set_element_translation` (schreiben).

`set_page_translation` ohne `status` (oder ohne `meta`) lässt den bisherigen Stand stehen: Eine veröffentlichte Übersetzung bleibt online, wenn der Agent nur den Titel korrigiert. Offline nimmt sie erst `status: "draft"`. Dasselbe gilt für `PUT /api/admin/pages/:id/translations/:lang`. SEO-Angaben (`meta`) werden überall ergänzt, nicht ersetzt: Weggelassene bleiben, ein leerer Text entfernt die Angabe. `PUT /api/admin/elements/:id/translations/:lang` nimmt mit `base` die Fassung, auf der die Bearbeitung beruht (`null` = es gab noch keine); hat inzwischen jemand gespeichert, kommt `409` mit der neuen Fassung.

### Sprache der Oberfläche

Jede Person sieht das Backend in ihrer Sprache: Deutsch, English, Français, Español, Italiano, Nederlands, 中文 oder 日本語. Gewählt wird unter **Mein Konto → Sprache der Oberfläche** – oder für andere in der Benutzerverwaltung (Benutzer bearbeiten). Die Wahl wird am Benutzer gespeichert und gilt auf jedem Gerät; mit den Sprachen der Website hat sie nichts zu tun. Geladen wird nur das Wörterbuch der gewählten Sprache.

**So funktioniert es:** Im Quelltext der Oberfläche stehen die Texte weiter auf Deutsch. Beim Bauen macht ein Vite-Plugin (`admin/i18n/`) sie übersetzbar – fester Text in Vorlagen, Beschriftungs-Attribute und Texte in Zeichenketten –, ohne dass etwas von Hand markiert wird. Der deutsche Text ist der Schlüssel: Steht er im Wörterbuch der gewählten Sprache, erscheint die Übersetzung, sonst der deutsche Text.

| Datei | Inhalt |
| --- | --- |
| `admin/src/locales/<kürzel>.json` | Texte der Oberfläche: deutsch → Zielsprache (`en`, `fr`, `es`, `it`, `nl`, `zh`, `ja`) |
| `admin/src/locales/<kürzel>.server.json` | Texte, die der Server mitliefert: Rechte, Menüpunkte und Einstellungen der Extensions |
| `admin/src/locales/<kürzel>.docs.json` | Texte der Dokumentation im Backend (`admin/src/lib/docs.ts`) |
| `admin/i18n/transform.mjs` | Erkennung der Texte (was übersetzt wird und was nicht) |

- **Neue Texte:** `npm run i18n -- --missing` (im Ordner `admin`) zeigt, was noch keine Übersetzung hat. Fehlende Texte erscheinen deutsch – nichts geht kaputt.
- **Neue Sprache:** Wörterbücher `admin/src/locales/<kürzel>.json` und `<kürzel>.server.json` anlegen, in `admin/src/lib/i18n.ts` und in `server/src/auth/session.ts` (jeweils `UI_LANGUAGES`) eintragen.
- **Qualität:** Alle Übersetzungen sind maschinell erstellt und nicht von Muttersprachlern geprüft. Sätze, die um einen eingesetzten Wert herum gebaut sind, können holprig klingen – besonders auf Chinesisch und Japanisch.
- **Regeln der Erkennung:** Zeichenketten zählen als Text, wenn sie einen Großbuchstaben oder Umlaut enthalten; kleingeschriebene Wörter ohne Umlaut („keine“, „mehr“) stehen in einer Liste in `transform.mjs`. Was mit `===` verglichen wird, bleibt wörtlich – sichtbare Texte deshalb nie als Kennung vergleichen.
- **Noch deutsch:** Fehlermeldungen des Servers und die Ansichten der Extensions (z. B. der Seiten-Assistent). Die Dokumentation im Backend ist mitübersetzt (`<kürzel>.docs.json`).

### Statistiken (Besucher und Aufrufe)

Unter **Statistiken** zeigt das Backend für 7/30/90 Tage oder 12 Monate: Besucher, Aufrufe, Seiten je Besuch, den Anteil der Besuche mit nur einer Seite und die Dauer je Besuch – dazu, wie viele gerade auf der Website sind, die meistbesuchten Seiten und Einstiegsseiten, Herkunft (Websites, Kampagnen über `utm_campaign`), Geräte (Geräteart, Browser, System, Sprache) und Ereignisse. Sehen darf sie, wer das Recht „Statistiken ansehen“ hat (`stats.view`) – das gilt auch für die Kacheln „Besucher“ und „Meistbesuchte Seiten“ auf der Übersicht. Gezählt wird, was die Website meldet – ohne Cookies:

```html
<script src="https://cms.example.com/visits.js" defer></script>
```

Das Skript meldet den ersten Aufruf und jeden Seitenwechsel (auch ohne Neuladen) an `POST /api/delivery/visit`, dazu Downloads und Klicks auf externe Links als Ereignis; in der Vorschau des Backends bleibt es stumm. Eigene Ereignisse: `data-elysium-event="Angebot angefragt"` an einem Knopf oder `elysiumVisits.event('Name')`. Ohne fremdes Skript geht es genauso (freiwillig zusätzlich `w` = Fensterbreite, `c` = Kampagne; ein Ereignis ist `{ "e": "Name" }`):

```js
navigator.sendBeacon('https://cms.example.com/api/delivery/visit', JSON.stringify({ p: location.pathname, r: 'woher.example' }));
```

- **Was gespeichert wird:** Summen je Tag (gesamt, je Adresse und je Wert: Herkunft, Kampagne, Geräteart, Browser, System, Sprache, Einstiegsseite, Ereignis). Dauer und „nur eine Seite“ ergeben sich aus den Aufrufen eines Besuchers am selben Tag; Pausen über 30 Minuten zählen nicht zur Dauer. Für „Besucher“ entsteht aus IP-Adresse und Browser ein Fingerabdruck mit einem täglich wechselnden Zufallswert; er wird am Folgetag gelöscht. Besucher zählen deshalb je Tag.
- **Was nicht zählt:** Suchmaschinen und Werkzeuge (am Browser-Namen erkannt), die Vorschau im Backend, Adressen über 300 Zeichen. Eigene Besuche auf der Website zählen mit – auch wenn man im selben Browser im Backend angemeldet ist. Je Absender sind 120 Meldungen pro Minute erlaubt.
- **Unbekannte Adressen** (Seiten, die das Frontend selbst erzeugt) werden mitgezählt – höchstens 300 verschiedene je Tag, der Rest landet in einer Sammelzeile. Einzelne Seiten werden 25 Monate aufbewahrt, die Tagessummen dauerhaft.
- Die Antwort ist immer `204`, egal ob gezählt wurde. Hinter einem Proxy muss `ELYSIUM_TRUST_PROXY` stimmen, sonst sehen alle Besucher gleich aus.

### Live-Updates

Damit Besucher Veröffentlichtes sofort sehen, ohne neu zu laden, hält das Frontend einen Kanal zum Backend offen: `GET /api/delivery/events` (Server-Sent Events). Elysium CMS meldet dort `change` mit `{ event, pageId, path }`, sobald eine Seite veröffentlicht, zurückgezogen, verschoben, umbenannt oder gelöscht wird – nie Inhalte, und nichts über Entwürfe. Ist die Seite für Besucher (noch) nicht zu sehen – etwa mit späterem „Online ab“ oder unter einer Entwurfsseite –, kommt das Ereignis ohne `pageId` und `path` (beide `null`); das Frontend lädt dann einfach neu. Am einfachsten mit dem mitgelieferten Skript:

```html
<script src="https://cms.example.com/live.js"></script>
<script>
  elysiumLive.onChange((change) => ladeSeiteNeu());
</script>
```

Den Kanal gibt es nur bei öffentlicher Auslieferung; je Absender sind acht Verbindungen erlaubt. Hinter einem CDN muss zusätzlich dessen Cache geleert werden (z. B. per Webhook).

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

**Gleichzeitiges Bearbeiten:** Speichert jemand ein Element oder einen Datensatz, den du gerade offen hast, meldet Elysium CMS das beim Speichern („… hat dieses Element gespeichert, während du es bearbeitet hast“) – du kannst dann deren Fassung laden oder deine bewusst darüberschreiben. Nichts wird mehr still überschrieben.

### Entwürfe & Vorschau

Entwürfe sind nur mit `?preview=1` **und** einem Preview-Token sichtbar:

```bash
curl -H "Authorization: Bearer mdt_…" "http://localhost:4000/page/kontakt?preview=1"
```

Tokens legst du im Backend unter **API** an (Typ „Delivery“ oder „Preview“). Der Klartext wird nur einmal angezeigt; gespeichert wird nur ein Hash.

**Tokens und Kontoschutz:** Zum Anlegen eines Tokens (jeden Typs) fragt Elysium CMS nach dem aktuellen Passwort – mit einer fremden, offen gelassenen Sitzung allein lässt sich so kein dauerhafter Zugang anlegen. Die **Agent- und Preview-Tokens** eines Kontos werden widerrufen, wenn
- die Person ihr Passwort unter **Mein Konto** ändert,
- ein Administrator ihr in der Benutzerverwaltung ein neues Passwort setzt oder `npm run cli -- reset-password` läuft,
- ihr Anmeldeschutz zurückgesetzt wird (Benutzerliste → „Anmeldeschutz zurücksetzen“ oder `npm run cli -- reset-2fa`),
- sie unter **Mein Konto** die Authenticator-App einschaltet oder einen Passkey entfernt,
- sie über einen Link aus einer Mail (Passwort vergessen, Einladung, Link zum Zurücksetzen vom Admin) ein neues Passwort setzt.

Zeigt eine Website Entwürfe mit einem Preview-Token an, braucht sie danach einen neuen – die Meldung nach dem Speichern weist darauf hin.

**Delivery-Tokens bleiben** dabei bestehen: Sie zeigen nur Veröffentlichtes und stecken meist in der Website selbst – sie automatisch zu widerrufen, nähme die Website offline. Wer einen Missbrauch vermutet, widerruft sie unter **API-Zugriff** von Hand und legt neue an. Andere Änderungen am Konto (Name, Rollen, Sprache) lassen alle Tokens in Ruhe. Unter **API-Zugriff** sehen und widerrufen Administratoren alle Tokens; wer ohne Administrator-Rolle „API-Tokens verwalten“ darf, sieht und widerruft nur die eigenen.

Angemeldete Redakteure können Entwürfe im Browser direkt ansehen – der Button **JSON** im Seiten-Editor öffnet genau das.

### Öffentlich oder nur mit Token?

Standardmäßig sind veröffentlichte Seiten öffentlich abrufbar. Unter **Einstellungen** kannst du das abschalten; dann braucht jeder Request einen Token. Dort stellst du auch die erlaubten CORS-Origins ein.

### Mehrere Frontends (Live, Staging, Dev)

Unter **Einstellungen → Frontends** legst du per **+** beliebig viele Umgebungen an. Im Seiten-Editor öffnet **Ansehen** jede Seite direkt in der gewünschten Umgebung, und die Liste steht im JSON unter `site.frontends`. Mit „Aus Frontends übernehmen“ landen die Domains auch in der CORS-Liste.

---

## Das Backend benutzen

Unter **Infos** im Menü (oder über ⌘K) steht, was man zum Arbeiten wissen muss:

- **Dokumentation** – 14 kurze Kapitel für Redaktion, Entwicklung und Betrieb, mit Suche, Schaubildern und Beispielen, die schon die Adresse deiner Installation tragen. Die Texte stehen in `admin/src/lib/docs.ts`.
- **Hilfs-Assistent** – in eigenen Worten fragen, wie etwas geht („Wie veröffentliche ich eine Seite?“). Er antwortet auf Grundlage dieser README, kennt die Rechte der fragenden Person und verweist auf das passende Kapitel. Er sieht keine Inhalte und ändert nichts. Er gehört zur Extension „Seiten-Assistent“ und nutzt deren Zugang (Claude Code auf dem Server oder ein API-Schlüssel); ist sie aus, sagt die Seite, was zu tun ist. Fragen darf jede angemeldete Person, bis zu 50 Fragen am Tag; mit jeder Frage geht nur der passende Auszug dieser Referenz an die KI.
- **Lizenz** – die MIT-Lizenz in einem Satz und im Wortlaut, dazu die mitgelieferte freie Software.

Damit das Menü kurz bleibt, teilt sich Zusammengehöriges einen Menüpunkt; die Reiter stehen oben in der Ansicht: **Bausteine** (Inhaltstypen · Vorlagen · Globale Blöcke), **Benutzer** (Benutzer · Rollen) und **Einstellungen** (Allgemein · E-Mail · KI · API-Zugriff · Extensions · Update). Sichtbar ist ein Menüpunkt, sobald man eine seiner Ansichten sehen darf.

### Übersicht (Dashboard)

Die Übersicht besteht aus **Widgets**, und jeder Benutzer stellt sich seine eigene zusammen (**Übersicht anpassen**):

- **Formate wie bei Widgets auf dem Handy:** klein, mittel, groß – in einem festen Raster, damit alles lückenlos sitzt. Jedes Format zeigt anders viel: „Zuletzt bearbeitet“ zeigt klein drei Seiten, mittel sechs, groß zwölf mit Pfad.
- **Platzieren:** Widget am Kopf greifen und an die gewünschte Stelle ziehen – auch in eine andere Spalte. Die anderen rücken nach, Lücken nach oben schließen sich von selbst.
- **Größe ändern:** an der Ecke unten rechts ziehen. Welche Formate es gibt, hängt vom Widget ab.
- **Hinzufügen und entfernen:** unten unter „Widget hinzufügen“ bzw. mit × am Widget. „Standard wiederherstellen“ setzt alles zurück.

Mitgeliefert werden: Kennzahlen, Schnellzugriff, Zuletzt bearbeitet, Noch nicht veröffentlicht, Geplant, Ohne SEO-Angaben, Aktivität, Neueste Dateien, Bilder ohne Alt-Text, Besucher, Meistbesuchte Seiten, Sammlungen, Papierkorb, Sicherung, Webhooks, Team, Notiz (ein Zettel nur für dich) und Inhalte abrufen. Angeboten wird jeweils nur, wofür der Benutzer die Rechte hat; Listen zeigen nur Seiten aus dem eigenen Seitenbereich. Extensions können eigene Widgets beisteuern (siehe `registerDashboardWidget`).

### Seitenbaum

- **Verschieben:** Seite ziehen und auf eine andere fallen lassen. Oberes Drittel = davor, Mitte = hinein, unteres Drittel = dahinter. Ganz unten erscheint beim Ziehen eine Zone „Auf oberste Ebene“.
- **Anlegen:** `+` an einer Seite (Unterseite) oder `Neu` oben. Typen: *Seite*, *Ordner* (nur Gruppierung, nicht abrufbar), *Link* (Weiterleitung).
- **Menü `…`:** Unterseite / Seite danach anlegen, duplizieren, veröffentlichen, JSON ansehen, löschen. Beim Duplizieren kommen die Übersetzungen mit – die der Seite als Entwurf mit eigener Adresse („…-kopie“).
- Grüner Punkt = live, oranger Ring = Entwurf. Durchgestrichenes Auge = in Navigation versteckt.

**Seite auswählen:** Überall, wo eine Seite gewählt wird (Link-Felder, Ziel einer Weiterleitung, Ziel beim Import), öffnet sich der Seitenbaum als Dialog – aufklappbar, mit Suche nach Titel oder Pfad – statt eines langen Dropdowns.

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
| Umgebungen | Nur in bestimmten Frontends (Live, Staging, Dev …, je nachdem was unter Einstellungen gepflegt ist). Das Frontend weist sich per `?env=Staging` oder Header `X-Elysium-Env: Staging` aus; Elemente ohne Beschränkung bekommt jeder |
| Sprungmarke | Erscheint im JSON als `anchor` (z. B. für `/seite#kontakt`) |

Im eingeklappten Element zeigen kleine Hinweise, ob es geplant, abgelaufen oder auf Umgebungen beschränkt ist.

### Elemente in der Seitenansicht

Unter **Seiten** steht jedes Element eingeklappt als Zeile; ein Klick klappt seine Felder direkt darunter auf, alle Aktionen (verschieben, kopieren, duplizieren, ausblenden, löschen) liegen hinter „⋯“. Mit dem Schalter **Vorschau aus dem Frontend** zeigt jede Zeile zusätzlich eine Miniatur, die dein Frontend selbst rendert – genau so, wie das Element auf der Website aussieht (gespeicherter Arbeitsstand, auch bei Entwürfen). Dafür lädt das Backend die Seite je Element klein im Hintergrund, sobald die Zeile in Sicht kommt; nötig ist nur die Bridge, die auch „Visuell bearbeiten“ braucht. Antwortet das Frontend nicht, bleibt es bei den Zeilen: Titel, Typ, kurzer Auszug und das erste Bild.

### Elemente kopieren, einfügen & duplizieren

Jedes Element hat beim Hovern **Kopieren** und **Duplizieren**. Kopierte Elemente lassen sich auf derselben oder jeder anderen Seite einfügen – zwischen zwei Elementen (neben der gestrichelten Leiste) oder unten neben „Element hinzufügen“. Die Zwischenablage gilt auch über Browser-Tabs hinweg und bleibt erhalten, bis du sie leerst (×) – so kannst du ein Element mehrfach einfügen.

Kopiert wird der gespeicherte Stand inklusive Einstellungen, Sichtbarkeit, Übersetzungen und verschachtelter Elemente. Auf Live-Seiten landet die Kopie wie jede Änderung im Arbeitsstand und geht erst mit „Veröffentlichen“ live.

### Live-Vorschau & Inline-Bearbeitung

Unter **Visuell bearbeiten** in der Navigation läuft dein Frontend groß in der Mitte (Live, Staging, Dev – oder das mitgelieferte Demo-Frontend unter `/demo`), links der Seitenbaum. Texte klickst du direkt an und tippst los. Alles andere erscheint in einem kleinen Fenster direkt am Klickpunkt (darunter, bei wenig Platz darüber; großer Inhalt scrollt im Fenster) – eine Seitenleiste gibt es hier bewusst nicht: Ein Klick auf einen **Button** lässt dich in ihm schreiben und zeigt daneben nur sein Link-Ziel, ein Klick auf ein **Bild** zeigt nur dieses Bild zum Tauschen. Was sich nicht anklicken lässt (Auswahlen, Listen-Einträge, noch leere Felder, Einstellungen wie Ausblenden oder Zeitraum), liegt hinter **Felder** am Element. Daneben sitzt **KI** (wenn die Extension „Seiten-Assistent“ eingeschaltet ist): in eigenen Worten sagen, was anders werden soll, und das Element wird überarbeitet – zurücknehmen geht unter „Seiten-Assistent“. Welches Link-Feld zu einem Button gehört, erkennt Elysium CMS am Namen (`ctaLabel` → `ctaLink`); wer es genau festlegen will, schreibt `data-elysium-link="ctaLink"` an den Link. Änderungen sammeln sich unten in einer Leiste:

- **Verwerfen**: setzt alle Änderungen zurück.
- **Speichern** (⌘S): bei einer Entwurfsseite bleibt die Seite Entwurf.
- **Speichern & veröffentlichen**: speichert alles und schaltet die Seite in einem Schritt live.
- **Live speichern**: ist die Seite schon live, sind die Änderungen damit sofort sichtbar.

**Seite direkt in der Vorschau aufbauen:** Vor, zwischen und nach den Elementen steht immer eine gestrichelte Leiste **Element hinzufügen** – dieselbe wie im Seiten-Editor – für ein neues Element genau an dieser Stelle. Reicht der Abstand zwischen zwei Elementen nicht, rückt die Vorschau sie dafür etwas auseinander; die Leiste ist so breit wie der Inhalt der Website. Fährst du über ein Element, erscheinen oben rechts Knöpfe für die übrigen Felder, zum Verschieben, Duplizieren und Löschen. Ein neues Element kommt mit Platzhaltern („Überschrift“, „Hier steht dein Text …“, Links zeigen vorläufig auf die Startseite), damit es samt Buttons sofort zu sehen ist; der erste Text ist gleich markiert – einfach lostippen. Bilder bleiben leer und werden über **Felder** gesetzt. Auf einer leeren Seite steht stattdessen „Erstes Element hinzufügen“ in der Mitte. Die Knöpfe gibt es nur mit Bearbeitungsrecht und in der Standardsprache.

Damit das klappt, bindet das Frontend ein kleines Skript ein und markiert seine Elemente und Textfelder:

```html
<script src="https://cms.example.com/bridge.js"></script>

<section data-elysium-element="42">
  <h2 data-elysium-field="headline">…</h2>
  <!-- Repeater: Index im Pfad -->
  <summary data-elysium-field="items.0.question">…</summary>
  <!-- Verschachtelte Elemente: Feld.<id>.data.<feld> -->
  <h2 data-elysium-field="left.k3j9x2.data.headline">…</h2>
  <!-- Richtext: Pfad zum Textknoten im TipTap-JSON -->
  <p><span data-elysium-field="body.content.0.content.0">…</span></p>
</section>

<script>
  // Ungespeicherte Änderungen aus dem Editor sofort anzeigen
  elysium.onUpdate((json) => render(json));
</script>
```

Inline bearbeitbar sind Text-, Mehrzeilig- und Richtext-Felder. Bei Richtext ändert man nur den vorhandenen Text: Absätze, Überschriften und Listenpunkte behalten ihre Struktur und Formatierung wie fett oder Links. Neue Absätze oder Listenpunkte legt man im Panel an. Der Nuxt-Beispiel-Renderer (`ElysiumRichText` mit `field`-Prop) und das Demo-Frontend setzen die Pfade automatisch.

Außerhalb des Editors tut das Skript nichts. Ohne Bridge funktioniert die Vorschau trotzdem, nur eben mit Neuladen. Das Frontend muss sich im Admin einrahmen lassen (kein `X-Frame-Options: DENY`).

Platz sparen: Die Hauptnavigation lässt sich auf Icons einklappen (Knopf neben dem Logo oder ⌘.). Die Breite des Seitenbaums ziehst du am Trenner zur Vorschau; Doppelklick setzt sie zurück.

### Qualitätssicherung

Der Menüpunkt **Qualitätssicherung** geht alle Seiten durch (im eigenen Seitenbereich) und sammelt, was vor dem Veröffentlichen auffallen sollte: Links zu gelöschten oder unveröffentlichten Seiten, leere Pflichtfelder, vergessene Platzhaltertexte, Bilder ohne Alt-Text, fehlende SEO-Angaben, veröffentlichte Seiten ohne Inhalt, fehlende Übersetzungen und Änderungen, die seit über zwei Wochen unveröffentlicht liegen. Oben steht, wovon es wie viel gibt (ein Klick filtert), darunter je Seite die Hinweise mit Knöpfen zur Seite und zum visuellen Editor. Geprüft wird der Arbeitsstand. **Externe Links** ruft die Prüfung auf Knopfdruck wirklich auf (höchstens 80 je Lauf, mit denselben Sperren für interne Adressen wie bei Webhooks).

### Vorlagen & globale Blöcke

Beides liegt unter **Bausteine** und wird dort eingefügt, wo man auch neue Elemente hinzufügt („Element hinzufügen“ → Reiter „Vorlagen“ / „Globale Blöcke“).

- **Vorlagen** sind gespeicherte Elemente – einzelne (Menü ··· am Element → „Als Vorlage speichern“) oder der Inhalt einer ganzen Seite (Menü ··· im Seitenbaum). Beim Einfügen entstehen **eigenständige Kopien** samt Einstellungen und Übersetzungen; die Vorlage hängt nicht an ihrer Quelle. Neue Seiten können mit einer Seiten-Vorlage starten. Gibt es einen Inhaltstyp nicht mehr, wird nur dieses Element übersprungen.
- **Globale Blöcke** werden an **einer** Stelle gepflegt und erscheinen auf jeder Seite, die sie zeigt (z. B. ein Kontakt-Band). Auf der Seite steht dafür ein gewöhnliches Element, das auf den Block zeigt (`settings.blockId`); Typ und Inhalt nimmt die Auslieferung vom Block – auch bei bereits veröffentlichten Seiten, ohne dass sie neu veröffentlicht werden müssen. Frontends merken davon nichts: Sie bekommen ein normales Element. Sichtbarkeit, Zeitfenster und Sprungmarke bleiben je Seite einstellbar.

Weil ein Block sofort überall wirkt, ändert ihn nur, wer veröffentlichen darf (`pages.publish`) – und wer auf Seitenbereiche beschränkt ist, nur solange der Block nirgends außerhalb davon steht, weder im Arbeitsstand noch in der Live-Version einer Seite. Einfügen darf ihn jeder, der Seiten bearbeitet.

**Seitenbereiche:** Vorlagen von Personen ohne Seitenbereich sind für alle geteilt – wie bisher. Vorlagen von Personen *mit* Seitenbereich können Entwürfe aus diesem Bereich enthalten: Wer selbst auf Seitenbereiche beschränkt ist, sieht sie nur, wenn sie aus einer Seite seines Bereichs stammen oder er sie selbst gespeichert hat. Ob eine Vorlage geteilt ist, wird beim Speichern festgehalten; eine spätere Rollenänderung ändert daran nichts. (Update auf 0.6.1: Ältere Vorlagen haben diesen Vermerk nicht – sie gelten als geteilt, solange die Person, die sie gespeichert hat, aktiv ist, Seitenrechte hat und keinen Seitenbereich. Bekommt ein Admin später einen Seitenbereich oder verliert er seine Rollen, sind seine älteren Vorlagen nur noch für ihn und Personen ohne Seitenbereich zu sehen.) Umbenennen und löschen darf eine Vorlage, wer sie gespeichert hat oder auf alle Seiten zugreift. Steht ein globaler Block nur auf unveröffentlichten Seiten außerhalb des Bereichs, bekommt er dessen Inhalt nicht zu sehen (`locked: true`, `data` leer) und kann ihn nicht einfügen; sobald der Block auf einer öffentlichen Seite steht oder in seinem Bereich verwendet wird, ist er für ihn wie gewohnt da. „Vom Block lösen“ macht aus dem Element wieder ein eigenständiges mit demselben Inhalt; wird ein Block gelöscht, passiert das auf allen Seiten – veröffentlichte behalten dabei seinen letzten Inhalt.

API: `GET/POST /api/admin/templates`, `POST /api/admin/pages/:id/elements/from-template`, `GET/POST/PATCH/DELETE /api/admin/blocks`, `POST /api/admin/pages/:id/elements/from-block`.

### Veröffentlichungen – mehrere Seiten gemeinsam

Eine **Veröffentlichung** bündelt Seiten und Datensätze, die zusammen online gehen sollen – etwa alle Seiten einer Kampagne. Hinzufügen kann man unter **Veröffentlichungen** oder direkt im Editor (Status der Seite → „Gemeinsam veröffentlichen“). Im Code und in der API heißt das `releases`. Die Liste zeigt vorab, was das Veröffentlichen bewirkt: *geht online*, *wird aktualisiert* oder *keine Änderung*.

- **Jetzt veröffentlichen** oder einen **Termin** setzen. Veröffentlicht wird der Arbeitsstand, den die Einträge in dem Moment haben. Solange ein Termin gesetzt ist, ändert die Seiten darin (Elemente, Übersetzungen, Eigenschaften, Verschieben, Verwerfen, Version laden) nur, wer `pages.publish` hat, die Datensätze darin nur, wer `records.publish` hat – auch über MCP und die Inhalte-Schnittstelle für Extensions (`ctx.content`, wenn eine `userId` mitkommt). So geht zum Termin nichts mit online, was jemand ohne dieses Recht nach der Planung eingetragen hat. Wer das Recht nicht hat, sieht im Seiten- bzw. Datensatz-Editor einen Hinweis mit Termin und der Person, die geplant hat; dieselben Angaben stehen in der Meldung, falls er doch speichert (`GET /api/admin/releases/for/:kind/:id` liefert dafür `publishAt` und `scheduledBy`).
- **Ganz oder gar nicht:** Erst wird alles geprüft (Rechte, Seitenbereiche, Pflichtfelder der Datensätze, Einsprüche von Extensions), dann in einer Transaktion geschrieben. Scheitert ein Eintrag, geht nichts online.
- **Rechte:** Sammeln darf, wer Seiten bearbeitet (im eigenen Bereich). Veröffentlichen und planen braucht `pages.publish`, mit Datensätzen zusätzlich `records.publish`. Eine geplante Veröffentlichung ändert oder löscht nur, wer veröffentlichen darf; einen Datensatz nimmt in sie nur auf, wer `records.publish` hat. Eine Veröffentlichung ohne Termin umbenennen, Einträge herausnehmen oder löschen darf, wer sie angelegt hat, wer `pages.publish` hat oder wer auf alle Seiten zugreift. Seiten außerhalb des eigenen Bereichs nimmt niemand mit Seitenbereich heraus, und eine Veröffentlichung mit solchen Seiten löscht er nicht.
- **Termine** prüft der Server alle 20 Sekunden (und beim Start). Sie laufen mit den Rechten des Kontos, das den Termin gesetzt hat – so, wie sie *dann* sind. Klappt es nicht (Konto deaktiviert, Recht entzogen, Pflichtfeld fehlt), bleibt die Veröffentlichung offen, der Termin wird entfernt und der Grund steht dort und im Verlauf.

Jede Seite bekommt dabei eine Version mit dem Vermerk „Veröffentlichung „Name““; Webhooks und Live-Updates feuern wie beim einzelnen Veröffentlichen.

### Gemeinsam arbeiten: Anwesenheit & Kommentare

Im Kopf beider Editoren siehst du, **wer die Seite gerade auch offen hat** (Kürzel der Personen, Name beim Darüberfahren). Speichert jemand ein Element, das du gerade bearbeitest, fragt Elysium CMS beim Speichern nach, statt still zu überschreiben.

Über **Kommentare** hinterlässt du dem Team Notizen – zur ganzen Seite oder zu einem einzelnen Element (ein Klick auf das Element im Kommentar springt dorthin). Kommentare lassen sich abhaken und wieder öffnen; löschen kann sie, wer sie geschrieben hat (oder ein Administrator). Sehen und schreiben darf, wer die Seite sehen darf – Seitenbereiche gelten auch hier. Kommentare sind rein intern und erscheinen nie in der Delivery-API. Landet eine Seite im Papierkorb, gehen ihre Kommentare mit ihr verloren.

### Medien & Ordner

Unter **Medien** liegen alle Dateien (JPG, PNG, GIF, WebP, AVIF, PDF, MP4). Sortieren lassen sie sich in **Ordner**, auch verschachtelt (bis sechs Ebenen):

- **Neuer Ordner** legt im gerade geöffneten Ordner an; über „…“ an der Kachel benennst du um oder löschst.
- **Einsortieren:** Datei auf einen Ordner ziehen (oder auf eine Stelle im Pfad oben, um sie wieder hinauszulegen) – oder im Detaildialog unter „Ordner“ wählen. Ordner lassen sich genauso ineinander ziehen. Hochgeladenes landet im geöffneten Ordner.
- **Ordner löschen** löscht nie Dateien: Was darin lag, liegt danach eine Ebene höher.
- Die **Suche** geht immer über alle Ordner. Der Dialog „Datei wählen“ im Editor zeigt dieselben Ordner und merkt sich, wo du zuletzt gewählt hast.

**Verwendet in:** Der Detaildialog einer Datei zeigt, wo sie eingesetzt ist – Seiten (mit Link, auch wenn sie nur noch im veröffentlichten Stand steckt), Datensätze, Social-Media-Bild, Logo/Favicon. Beim Löschen warnt Elysium CMS, wenn die Datei noch verwendet wird.

Ordner sind reine Ordnung fürs Backend: Adressen der Dateien und die Delivery-API ändern sich dadurch nicht. Beim Export mit Dateien wandern die Ordner mit.

### Papierkorb

Gelöschte **Seiten** (samt Unterseiten, Elementen, Übersetzungen, Versionen und Weiterleitungen) und **Datensätze** landen 30 Tage im **Papierkorb** und lassen sich von dort vollständig wiederherstellen – mit ihren alten IDs, sodass Links aus anderen Seiten und Seitenbereiche von Rollen wieder stimmen.

- War etwas veröffentlicht, kommt es nur dann wieder öffentlich zurück, wenn du veröffentlichen darfst – sonst als Entwurf.
- Gibt es die frühere übergeordnete Seite nicht mehr (oder ist sie inzwischen ein Link), landet die Seite als Entwurf auf der obersten Ebene – dort könnte sie sonst zum ersten Mal öffentlich werden; ist ihr Pfad inzwischen belegt, bekommt sie einen neuen Slug. Beides steht in der Meldung. Hat inzwischen eine andere Seite die übersetzte Adresse der zurückgeholten (z. B. `/en/products`), bekommt die zurückgeholte Übersetzung eine freie Adresse (`products-2`) und wird Entwurf – auch das steht in der Meldung. Wer auf Seitenbereiche beschränkt ist, kann eine Seite nur in seinen Bereich zurückholen – würde sie außerhalb landen, lehnt Elysium CMS ab, und jemand mit Zugriff auf alle Seiten muss sie wiederherstellen.
- „Endgültig löschen“ und „Papierkorb leeren“ gibt es für alle, die löschen dürfen; nach 30 Tagen räumt der Papierkorb sich selbst auf. Einen veröffentlichten Datensatz löschen (und endgültig löschen) darf nur, wer `records.publish` hat – Löschen nimmt ihn sofort offline, wie „Zurückziehen“.

Dateien aus der Medienverwaltung wandern nicht in den Papierkorb – sie werden direkt gelöscht.

### Datensätze (Sammlungen)

Für Inhalte ohne eigene Seite – News, Produkte, Teammitglieder, Kategorien, Footer-Texte – gibt es **Datensätze**. Eine Sammlung ist ein Inhaltstyp mit der Art *Datensatz*; angelegt wird sie unter **Datensätze → Sammlung anlegen** (oder unter Inhaltstypen).

- Einträge haben wie Seiten Arbeitsstand und Live-Stand (Speichern / Veröffentlichen / Verwerfen) und eine Konfliktwarnung.
- **Versionen:** Jede Veröffentlichung wird festgehalten (unten im Eintrag, die letzten 30). „Wiederherstellen“ macht eine frühere Fassung zum Arbeitsstand – live geht sie erst mit „Veröffentlichen“. Was du verwirfst oder beim Wiederherstellen überschreibst, wird vorher als Sicherung abgelegt. Hat sich der Inhaltstyp seitdem geändert, wird der alte Stand an die heutigen Felder angepasst.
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
| Richtext | TipTap-JSON; Absätze und Überschriften mit `attrs.textAlign` (`center`/`end`), wenn sie nicht am Zeilenanfang stehen |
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
| Redaktion | Seiten anlegen, bearbeiten, veröffentlichen, löschen; Medien; Statistiken |
| Autor | Seiten anlegen und bearbeiten, Medien – **nicht** veröffentlichen oder löschen |

**Anmeldeschutz (freiwillig):** Unter „Mein Konto“ kann jede Person für sich zwei Dinge einschalten – nichts davon ist Pflicht:

- **Authenticator-App:** Beim Anmelden fragt Elysium CMS nach dem Passwort zusätzlich einen sechsstelligen Code ab (Google Authenticator, 1Password, Authy …). Beim Einrichten gibt es zehn Wiederherstellungscodes für den Fall, dass das Gerät weg ist – sie werden nur einmal angezeigt.
- **Passkeys:** Anmelden ohne Passwort, mit Fingerabdruck, Gesicht oder Geräte-PIN („Mit Passkey anmelden“ auf der Anmeldeseite). Ein Passkey ersetzt Passwort und Code. Passkeys brauchen https (oder localhost) und einen Domainnamen; hinter einem Reverse Proxy muss `ELYSIUM_PUBLIC_URL` gesetzt sein, weil der Passkey an genau diese Adresse gebunden wird.

Einrichten, Ausschalten und neue Codes verlangen jeweils das aktuelle Passwort. Hat jemand sein Gerät verloren, setzt ein Administrator den Schutz in der Benutzerliste zurück („Anmeldeschutz zurücksetzen“) – oder du per CLI: `npm run cli -- reset-2fa`. In der Benutzerliste zeigt ein Schild-Symbol, wer zusätzlich geschützt ist.

**Einladen und „Passwort vergessen“:** Ist der Mail-Versand eingerichtet, lädst du neue Benutzer per E-Mail ein (sie legen ihr Passwort selbst fest), schickst einer Person über das Menü „⋯“ einen Link zum Zurücksetzen, und auf der Anmeldeseite erscheint „Passwort vergessen?“. Einzelheiten unter [E-Mail](#e-mail).

Eigene Rollen setzt du aus Einzelrechten zusammen. Zwei Bereiche hängen an einem eigenen Recht: **Statistiken** an „Statistiken ansehen“ (`stats.view`; Rollen, die schon Seiten ansehen durften, haben es beim Update behalten) und **Bausteine → Inhaltstypen** an „Inhaltstypen verwalten“ (`contentTypes.manage`) – ohne es zeigt der Bereich „Bausteine“ nur Vorlagen und globale Blöcke. Niemand kann Rechte vergeben, die er selbst nicht hat, und der letzte aktive Administrator kann weder gelöscht noch herabgestuft werden.

**Seitenbereiche:** Eine Rolle lässt sich auf Teilbäume beschränken (wie DB-Mounts in TYPO3) – z. B. darf das Karriere-Team nur unter „/karriere“ arbeiten. Benutzer mit solchen Rollen sehen im Seitenbaum nur ihre Bereiche. Die Beschränkung gilt durchgängig: Sie können weder sich noch anderen eine Rolle mit größerem Bereich geben, keine Konten mit größerem Bereich verwalten, keine Preview-Tokens anlegen und fremde Entwürfe auch nicht über die Vorschau abrufen. Liegt die Startseite eines Bereichs im Papierkorb, bleibt die Rolle trotzdem darauf beschränkt (ihre Benutzer sehen dort dann nichts) und lässt sich weiter bearbeiten; nach dem Wiederherstellen gilt der Bereich wieder. Neue Bereiche müssen auf vorhandene Seiten zeigen.

### Export & Import

Unter **Einstellungen → Export & Import** (oder per CLI) lassen sich alle Seiten, Inhalte, Übersetzungen, Inhaltstypen und Weiterleitungen als eine JSON-Datei sichern – auf Wunsch mit Dateien. Mit Dateien geht das bis 150 MB an Dateien zusammen (beim Erzeugen braucht der Server grob das Vierfache an Arbeitsspeicher); darüber lehnt Elysium CMS vorab ab – dann ohne Dateien exportieren und den Ordner `uploads` **vor** dem Import auf den anderen Server kopieren (der Import findet die Dateien dort), oder eine Sicherung nutzen.

- **Hinzufügen:** hängt die importierten Seiten als Entwürfe unter eine Zielseite
- **Alles ersetzen:** z. B. um Staging nach Live zu übertragen

IDs werden neu vergeben; Seiten-Links und Bilder in den Inhalten werden automatisch umgeschrieben. Offene Änderungen bleiben offen: Live geht der veröffentlichte Stand (Exporte vor 0.10 enthalten nur die Arbeitskopie). Was nicht mitkommen kann – Sprachen oder Inhaltstypen, die es hier nicht gibt, fehlende Dateien, ungültige Weiterleitungen –, nennt die Antwort unter `warnings`. Eigene Empfänger einzelner Formulare stehen nicht in der Datei. Globale Blöcke wandern nicht mit: Elemente, die im Export auf einen Block zeigten, kommen als gewöhnliche Elemente mit ihrem letzten Inhalt an. Ist eine übersetzte Adresse schon belegt (etwa beim Hinzufügen des eigenen Exports), bekommt die importierte Übersetzung eine freie Adresse und wird Entwurf; die Meldung nennt die Anzahl (`translationsMoved`). Eine Importdatei gilt als nicht vertrauenswürdig: Alles darin läuft durch dieselben Prüfungen wie beim normalen Speichern (Felddefinitionen, Richtext-Whitelist, erlaubte Link-Schemata, Slugs).

```bash
npm run cli -- export sicherung.json --files
npm run cli -- import sicherung.json --replace
```

`--replace` legt wie im Backend vorher eine Sicherung an (klappt sie nicht, wird nichts geändert); `--parent <id>` braucht die Nummer einer vorhandenen Seite.

---

## Extensions

Im Backend unter **Extensions** gibt es zwei Bereiche:

- **Installiert** – alle gefundenen Extensions mit Schalter, Einstellungen und dem, was sie mitbringen (Inhaltstypen, Ereignisse, Routen, Rechte).
- **Eigene erstellen** – das Grundgerüst in drei Schritten: Titel eingeben, per Schalter wählen, womit sie startet (eigener Bereich im Backend mit eigenen Datensätzen, eigenes Content-Element, auf Ereignisse reagieren, Einstellungen), **„Extension anlegen“** drücken. Ordner und `extensions/<name>/index.ts` entstehen von selbst, die Extension ist **direkt installiert und eingeschaltet**; in der Entwicklung (`npm run dev`) startet der Server daraufhin neu und ihr Bereich erscheint im Menü. Der Baukasten bleibt bewusst klein – alles Weitere geht per Code, und am Ende der erzeugten Datei steht ein Spickzettel mit allen Möglichkeiten.
- **Von der KI schreiben lassen** (ebenfalls unter „Eigene erstellen“, nur für Administratoren, KI-Funktionen müssen eingeschaltet sein): in eigenen Worten beschreiben, was fehlt. Die KI schreibt die Extension, der Server prüft den Code und zeigt, was sie kann – am Code abgelesen, nicht von der KI behauptet. Punkte mit Warnzeichen (verschickt E-Mails, ohne Anmeldung erreichbar, löscht Inhalte …) genau ansehen; „Code ansehen“ zeigt die ganze Datei. Mit **„Ändern lassen“** entsteht eine neue Fassung. Erst **„Freigeben …“** mit dem aktuellen Passwort schreibt sie nach `extensions/<name>/index.mjs`, installiert sie und schaltet sie ein.

  - Abgelehnt wird Code, der an Dateien, Datenbank, Programme, Umgebungsvariablen oder andere Pakete will – und alles, was die Prüfung nicht nachvollziehen kann.
  - Freigegeben wird genau die gelesene Fassung (Prüfsumme). Jede Installation steht im Verlauf.
  - Im Betrieb bekommt die Extension nur die Daten einer Anfrage und kann nur mit Daten (JSON) antworten. Daran erinnert die erste Zeile der Datei, `// elysium:checked` – bitte stehen lassen.
  - Die Prüfung ersetzt keinen eigenen Blick: Freigegebener Code läuft auf dem Server und darf alles, was in der Liste steht.
  - Entwürfe gelten 24 Stunden und gehen bei einem Neustart verloren. An den Anbieter gehen die Beschreibung und die Namen der Inhaltstypen und Extensions. In Produktion gibt es ohne `ELYSIUM_ALLOW_SCAFFOLD=true` nur den Download.
- **Deinstallieren** (Papierkorb-Symbol unter „Installiert“): Die Extension wird sofort abgeschaltet, ihr Ordner wandert nach `extensions/.papierkorb/` (zum Zurückholen einfach zurückschieben), ihre Einstellungen werden gelöscht. Inhalte, die ihre Typen verwenden, bleiben gespeichert.

  Weil Extensions mit vollen Rechten auf dem Server laufen, ist das Anlegen eng gefasst: nur für Administratoren, der Server erzeugt die Datei selbst aus den geprüften Angaben (Code aus dem Browser nimmt er nicht an, auch bei KI-Entwürfen nennt der Browser nur die freigegebene Fassung), Vorhandenes wird nie überschrieben. In Produktion ist es ausgeschaltet, bis `ELYSIUM_ALLOW_SCAFFOLD=true` gesetzt ist – dort gehört Code ins Deployment.

Eine Extension ist ein Ordner in `extensions/` mit einer `index.ts`:

```ts
import { defineExtension } from '@elysium/server/extension';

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
| `ctx.registerBackendModule({ key, label, icon, permission, view, actions })` | **Eigener Bereich im Backend**: Menüpunkt unter „Erweiterungen“. `view()` liefert Bausteine, die das Backend im eigenen Design darstellt – ganz ohne Frontend-Code, auf Wunsch auf mehrere Reiter verteilt. `permission` ist ein Recht oder eine Liste, von der eines genügt; ohne Angabe oder als leere Liste (`[]`) sieht den Bereich jeder Angemeldete – Aktionen prüfen dann selbst mit `user.can(…)` |
| `ctx.registerDashboardWidget({ key, title, description, size, permission, view })` | **Widget für die Übersicht**: `view()` liefert Bausteine (Kennzahlen, Text, Tabelle) und optional einen Link in den eigenen Bereich. Ob und wo es auf der Übersicht steht, entscheidet jeder Benutzer selbst |
| `ctx.registerEditorAction({ key, target, label, hint, input, purpose, run })` | **Aktion im Seiten-Editor**: Eintrag im Menü „Assistent“ der Seite (`target: 'page'`) oder Knopf an jedem Element (`target: 'element'`). Optional mit Eingabe (Freitext oder Auswahl). `run({ user, pageId, elementId, input })` gibt eine Meldung zurück; danach lädt der Editor die Seite neu. Mit `purpose: 'translate'` (Eingabe = Sprachkürzel) steht die Aktion zusätzlich als Knopf in jeder Übersetzung. Geprüft werden immer „Seiten bearbeiten“ und der Seitenbereich |
| `ctx.registerBackendModule({ key, label, page: '/ui/index.html' })` + `ctx.serveFiles('ui')` | **Komplett eigene Backend-Seite** (eigenes HTML/JS aus `extensions/<name>/ui/`), im Backend eingebettet |
| `ctx.registerRecordType({ key, name, fields, menu, delivery })` | **Eigene Datensätze** als Datenablage – erscheinen unter „Datensätze“ und in der Delivery-API. Mit `menu: false` stehen sie nicht in der Liste „Datensätze“ (die Extension zeigt sie in ihrem eigenen Bereich, sonst stünden sie doppelt); Bearbeiten unter `/records/<typ>/<id>`, Neu-Anlegen über `/records/<typ>/new`, Verweis-Felder, Papierkorb, Suche im Backend und MCP funktionieren unverändert. Mit `delivery: 'pages'` gehen die Einträge nur über Seiten nach außen – als Verweis aus einem Element –, nicht einzeln (`/api/delivery/records/<typ>/<id>` antwortet 404), nicht als Liste und nicht in der Suche |
| `ctx.registerContentType({ key, name, fields })` | Eigenes Content-Element |
| `ctx.content.pages / .elements / .records / .media / .contentTypes` | Inhalte lesen und schreiben – mit denselben Prüfungen wie das Backend. Auch anlegen, ändern und löschen: `pages.create / .update / .delete`, `elements.create / .update / .move / .delete`, `contentTypes.create / .delete`, `media.upload / .delete / .folders / .usage` (Upload auf Wunsch in einen Ordner: `{ folder: 'Team/Portraits' }`). Gelöschte Seiten und Datensätze landen im Papierkorb (`trash.restore(id)` holt sie zurück); ein gelöschtes Element lässt sich mit `elements.snapshot(id)` vorher festhalten und mit `elements.restore(snapshot)` wieder einsetzen. Veröffentlichter Stand eines Datensatzes (ohne offene Änderungen; `null`, wenn er nicht veröffentlicht ist): `records.published(id)` – `records.get(id)` liefert den Arbeitsstand. Übersetzungen: `translations.languages() / .page / .elements / .setPage / .setElement`. Vorher-Ereignisse anderer Extensions (`element:beforeSave`, `record:beforeSave`, `page:beforeDelete`) laufen dabei wie im Backend, die Nachher-Ereignisse (`element:afterSave`, `page:afterCreate` …) ebenso – nur die der schreibenden Extension selbst nicht |
| `ctx.on('page:afterPublish', …)` | Auf Ereignisse reagieren (nachher) |
| `ctx.before('element:beforeSave', …)` | **Vorher eingreifen**: prüfen, mit `throw ctx.reject('Grund')` ablehnen oder Daten verändert zurückgeben. Gilt auch, wenn andere Extensions (z. B. der KI-Assistent) über `ctx.content` schreiben. |
| `ctx.before('element:input', …)` | Gesendete Daten eines Elements **vor der Prüfung** umformen – auch die von Übersetzungen und globalen Blöcken. So gehen Werte aus Feldern, die es in der neuen Version nicht mehr gibt, nicht verloren |
| `ctx.request(url, { method, body, allowLoopback })` | **Anfrage mit Antwort** an eine im Backend einstellbare Adresse (z. B. die Schnittstelle eines Anbieters): dieselben Sperren wie `ctx.post`/`ctx.get`, keine Weiterleitungen, bis 10 Minuten und 10 MB. `allowLoopback` erlaubt im Produktivbetrieb Dienste auf diesem Rechner – nur, wenn die Adresse ausdrücklich `localhost`, `127.x.x.x` oder `[::1]` lautet |
| `ctx.mail.send({ to, subject, text, link })` | **Mail senden** über den unter Einstellungen → E-Mail eingerichteten Versand, im Layout der Mails von Elysium CMS – Einzelheiten unten |
| `ctx.transform('delivery:page', …)` | Ausgeliefertes JSON erweitern |
| `ctx.routes((app, { guard, pageAllowed }) => …)` | Eigene API unter `/api/ext/<name>/…` |
| `ctx.schedule({ key, label, everyMinutes, run })` | **Regelmäßige Aufgabe** – letzter Lauf und „Jetzt ausführen“ stehen unter „Installiert“ |
| `settings: [...]` + `ctx.settings()` | Einstellungsformular im Backend |
| `ctx.registerPermission(key, label)` | Eigenes Recht für Rollen |
| `ctx.db`, `ctx.log` | Datenbank (Schnittstelle von better-sqlite3, auch mit MySQL/MariaDB) und Protokoll |

**Mails senden** (`ctx.mail`):

```ts
if (ctx.mail.available()) {
  await ctx.mail.send({
    to: 'team@example.com',
    subject: 'Neue Anfrage',
    text: 'Über das Kontaktformular kam eine neue Anfrage.\n\nName: Bea',
    replyTo: 'bea@example.org',
    lang: ctx.mail.lang('team@example.com'),
    link: { url: ctx.mail.adminUrl('/ext/forms/einsendungen')!, label: 'Ansehen' },
  });
}
```

- `available()`: Versand eingerichtet und eingeschaltet (im Probelauf eines Updates nie) – nur dann etwas anbieten, das eine Mail verschickt.
- `send(…)`: `to` ist eine Adresse oder eine Liste mit höchstens 10 – mehrere Empfänger bekommen **eine** gemeinsame Mail. Leerzeilen in `text` trennen Absätze, einfache Zeilenumbrüche bleiben erhalten; alles wird maskiert (kein eigenes HTML). `link` wird zum Knopf, darunter steht die Adresse; nur `http://` und `https://`. `replyTo`: genau eine Adresse, an die Antworten gehen. Ungültige Angaben lehnt `send` mit einem Fehler ab.
- **Höchstens 60 Mails pro Stunde je Extension**; darüber, bei ausgeschaltetem oder nicht eingerichtetem Versand, im Probelauf eines Updates und wenn der Mail-Server ablehnt, kommt ein `MailError` mit einer Meldung für Menschen. Nicht mit zählen Aufrufe mit ungültigen Angaben, über dem Limit und solche, die Elysium CMS vor dem Senden ablehnt (ausgeschaltet, nicht eingerichtet, Probelauf); ein Fehler beim Mail-Server zählt dagegen mit.
- `lang(email)`: Sprache für eine Adresse – die Sprache der Oberfläche des Kontos mit dieser Adresse, sonst die Standardsprache der Website (falls es eine der Sprachen der Oberfläche ist), sonst Englisch. Ohne `lang` gilt für `send` dieselbe Regel wie für eine Adresse ohne Konto; davon hängt der Hinweis unter dem Knopf ab, Betreff und Text schreibt die Extension selbst.
- `adminUrl('/pfad')`: Adresse einer Backend-Seite für Links in Mails (`<Adresse für Links>/admin/pfad`), `null`, solange keine Adresse eingetragen ist.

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
    entfernen: ({ row }) => {
      // `row` kommt vom Browser – nur löschen, was zu diesem Bereich gehört
      const entry = ctx.content.records.get(Number(row));
      if (!entry || entry.type !== 'abonnent') throw ctx.reject('Diesen Eintrag gibt es nicht (mehr).');
      ctx.content.records.delete(entry.id);
    },
  },
});
```

Formularfelder sind dieselben wie bei Inhaltstypen (Text, Richtext, Zahl, Auswahl, Datum, Link, Medien, Datensatz-Verweis, Repeater …).

**Knöpfe als Link:** Ein Eintrag in `actions` kann statt `action` ein `to` haben – dann führt er in einen anderen Bereich des Backends, z. B. `{ to: '/records/notiz/new', label: 'Neue Notiz', primary: true }` (legt einen Eintrag an und öffnet ihn). Erlaubt sind nur Pfade im Backend, keine fremden Adressen.

**Knöpfe mit Kennung:** Ein Knopf im Baustein `actions` kann `row` mitgeben; die Aktion bekommt den Wert als `row`. So gilt eine Bestätigung nur für das, was gerade zu sehen war.

**Zeilen zum Öffnen:** Hat eine Tabellenzeile `_details` – Paare aus Bezeichnung und Text, höchstens 40 –, lässt sie sich anklicken, und ein Fenster zeigt die Einzelheiten. So bleibt die Liste kurz, und Ausführliches oder Persönliches steht nicht offen in der Tabelle. `details` an der Tabelle gibt dem Fenster seine Überschrift und nennt auf Wunsch eine Aktion, die beim Öffnen läuft (still, ohne Meldung – z. B. „als gelesen merken“). Die Knöpfe aus `rowActions` stehen auch im Fenster.

```ts
{
  type: 'table',
  columns: [{ key: 'zeit', label: 'Eingang' }, { key: 'von', label: 'Von' }],
  details: { title: 'Nachricht', openAction: 'geoeffnet' },
  rows: list.map((n) => ({ id: n.id, zeit: n.zeit, von: n.name, _details: [{ label: 'Nachricht', value: n.text }] })),
}
```

**Reiter:** Statt (oder zusätzlich zu) `blocks` gibt `view()` `tabs` zurück – jeder Reiter mit eigenen Bausteinen:

```ts
view: ({ user }) => ({
  title: 'Ablage',
  tab: 'eingang',                       // ohne Angabe in der Adresse offen; Standard: der erste Reiter
  tabs: [
    { key: 'notizen', label: 'Notizen', blocks: [/* … */] },
    ...(user.can(lesen) ? [{ key: 'eingang', label: 'Eingang', badge: ungelesen, blocks: [/* … */] }] : []),
  ],
}),
```

Das Backend zeigt die Reiter oben in der Ansicht (wie bei „Benutzer | Rollen“), `badge` als Zahl am Reiter. Der gewählte Reiter steht in der Adresse (`/admin/ext/<extension>/<key>?tab=eingang`) – Links und Neuladen landen also dort, und nach einer Aktion bleibt der Reiter offen, auch wenn `tab` inzwischen etwas anderes vorschlägt. Bausteine in `blocks` stehen über denen des Reiters, auf jedem Reiter gleich. Knöpfe und Formulare funktionieren in Reitern wie sonst auch. Einen Reiter, den jemand nicht sehen soll, lässt `view()` einfach weg – bei nur einem Reiter zeigt das Backend keine Reiterleiste. Mit einer Liste in `permission` (`[lesen, 'records.edit']`) sieht den Bereich, wer eines der Rechte hat; was jemand darin tun darf, prüfen `view()` und jede Aktion dann selbst mit `user.can(…)`.

Dauert etwas länger (ein Abruf bei einem fremden Dienst, ein großer Import), startet die Aktion die Arbeit im Hintergrund und kehrt sofort zurück. Gibt `view()` zusätzlich `refresh: 3` zurück, lädt das Backend die Ansicht alle drei Sekunden still nach – so sieht man den Fortschritt, ohne dass eine Anfrage minutenlang offen bleibt. Mit `user.pageAllowed(seitenId)` prüft ein Modul, ob der Benutzer in diesem Teil des Seitenbaums arbeiten darf (Seitenbereiche).

**Ereignisse (nachher):** `page:afterCreate`, `page:afterUpdate`, `page:afterPublish`, `page:afterUnpublish`, `page:afterMove`, `page:afterDelete`, `element:afterSave`, `element:afterDelete`, `media:afterUpload`
**Vorher-Ereignisse:** `element:input` (gesendete Daten, noch ungeprüft), `element:beforeSave`, `record:beforeSave` (dürfen Daten verändern), `page:beforePublish`, `page:beforeDelete`, `record:beforeDelete`, `record:beforeUnpublish` (dürfen ablehnen – z. B. einen Datensatz nicht löschen oder zurückziehen, solange Seiten ihn verwenden; gilt für Backend, MCP und `ctx.content`). Programmierfehler in einem Handler werden protokolliert und blockieren die Redaktion nicht – nur `ctx.reject(…)` lehnt ab. Sie laufen auch, wenn eine andere Extension über `ctx.content` schreibt (z. B. „Mit KI füllen“). Dort wird synchron gespeichert: Ein Handler, der erst später antwortet (`async`), lässt sich nicht abwarten – dann wird dort nicht gespeichert, im Backend schon. Prüfungen, die auch für den KI-Assistenten gelten sollen, also ohne `async` schreiben.
**Transforms:** `delivery:page`, `delivery:navigation`

Mitgeliefert:

- **`webhooks`** – schickt bei Veröffentlichung/Änderung einen HMAC-signierten POST an eine URL, z. B. einen Deploy-Hook von Vercel oder Netlify.
- **`reading-time`** – ergänzt jede Seite um `readingTime`, bringt den Inhaltstyp „Zitat“ und die Route `/api/ext/reading-time/stats` mit.
- **`ai-pages`** („Seiten-Assistent“) – KI, die auf Zuruf Seiten, Beispielbilder und Elementtypen anlegt, vorhandene Seiten überarbeitet und Entwürfe aufräumt. Siehe unten.

### Formulare (`forms`)

Einschalten unter **Extensions → Installiert**. Danach gibt es im Backend den Bereich **Formulare** mit zwei Reitern:

- **Formulare:** alle Formulare (Kontakt, Anfrage, Rückruf …) mit Anzahl der Felder, den Seiten, auf denen sie stehen („Verwendet auf“; Seiten außerhalb des eigenen Seitenbereichs nur als Anzahl), und dem Stand (Live, Entwurf, „Live · Änderungen offen“ – dann wartet eine Änderung am Formular aufs Veröffentlichen). **Neues Formular** öffnet den Editor: Name, Felder – einzeilig, E-Mail, Telefon, mehrzeilig, Kästchen zum Ankreuzen, jeweils wahlweise als Pflichtfeld (höchstens 20) –, Text des Knopfs und Meldung nach dem Absenden. Wie bei Datensätzen gilt erst, was **veröffentlicht** ist. Darunter steht **Benachrichtigung per Mail**: je Formular eigene Empfänger (siehe „Per E-Mail“).
- **Einsendungen:** was Besucher abgeschickt haben. Die Liste nennt nur Eingang, Formular und Absender – der Inhalt steht nicht offen in der Tabelle. Ein Klick auf die Zeile öffnet die Einsendung mit allen Angaben und der Seite; damit gilt sie als gelesen (zurück auf „neu“ und Löschen gehen in der Zeile oder im Fenster). Als Absender gilt die erste Angabe, die eine E-Mail-Adresse ist; fragt ein Formular keine Adresse ab, steht dort der Name (Felder, die „Name“ heißen, auch Vor- und Nachname). Das Widget auf der Übersicht zeigt ebenfalls nur, von wem und über welches Formular. Die Zahl am Reiter sind die neuen. Gibt es neue, öffnet sich der Bereich hier, sonst bei den Formularen.

Auf eine Seite kommt ein Formular mit dem Element **Formular**: Überschrift, Einleitung und die Auswahl des Formulars. Ein Formular kann auf mehreren Seiten stehen; Änderungen daran gelten überall, sobald sie veröffentlicht sind. Eine Seite mit einem noch nicht veröffentlichten Formular lässt sich nicht veröffentlichen (die Meldung nennt das Formular), und ein Formular, das noch auf einer Seite steht – im Arbeitsstand oder live –, lässt sich weder löschen noch zurückziehen (die Meldung nennt die Seiten).

**Rechte:** Formulare anlegen und bearbeiten darf, wer Datensätze bearbeiten darf (`records.edit`), den Reiter sieht, wer Seiten sehen darf. Formulare sind Datensätze und deshalb nicht an Seitenbereiche gebunden: Wer Datensätze bearbeiten darf, kann auch ein Formular ändern, das auf Seiten außerhalb seines Bereichs steht. Einsendungen sehen und löschen nur Rollen mit dem Recht **Formular-Einsendungen ansehen und löschen** – mit Seitenbereich nur die der eigenen Seiten. Die Empfänger je Formular pflegt nur, wer dieses Recht hat und im ganzen Seitenbaum arbeiten darf. Formulare stehen nicht zusätzlich unter **Datensätze** (Datensatz-Typ `formular-vorlage` mit `menu: false`).

**Ausgeliefert** wird das Element wie bis Version 1.x: `fields`, `submitLabel` und `success` stehen oben in den Daten des Elements, übernommen aus dem gewählten, veröffentlichten Formular – Frontends müssen nichts ändern. Daneben steht `form` (das Formular als Datensatz-Verweis). Die Einleitung kommt als Richtext in `text`; `intro` ist dieselbe Einleitung als einfacher Text, für Websites, die mit 0.9 oder früher gebaut sind. Formulare gehen nur über Seiten nach außen (`delivery: 'pages'`): keine Liste unter `/api/delivery/records/formular-vorlage`, kein Abruf einzeln, nicht in der Suche. Ist kein Formular gewählt oder das gewählte nicht veröffentlicht, ist `fields` leer und das Absenden antwortet mit 404. In der Vorschau zählt auch der Entwurf des Formulars. Ein Element, das noch in der Form von 1.x dasteht (siehe Umstellung), wird mit seinen eigenen Feldern ausgeliefert – genau so, wie es beim Absenden geprüft wird.

```json
{ "type": "formular", "data": { "headline": "Schreib uns", "text": { "type": "doc", "content": [ … ] }, "intro": "Wir antworten in zwei Tagen.", "form": { "id": 3, "type": "formular-vorlage", "title": "Kontakt", "data": { … } },
  "fields": [{ "label": "Name", "type": "text", "required": true }, …], "submitLabel": "Absenden", "success": "Danke!" } }
```

Das Frontend schickt die Eingaben in der Reihenfolge der Felder an Elysium CMS:

```http
POST /api/ext/forms/submit/42          ← ID des Formular-Elements
Content-Type: application/json

{ "values": ["Max Muster", "max@example.com", "Bitte um Rückruf.", true], "website": "", "elapsedMs": 8200, "lang": "en" }
```

`lang` (empfohlen auf mehrsprachigen Websites) ist die Sprache der Seite, auf der das Formular steht – also `page.lang` aus der Auslieferung. Damit gilt beim Absenden das Formular der veröffentlichten Übersetzung, denn in einer Übersetzung kann ein anderes Formular gewählt sein. Ohne `lang`, mit einer unbekannten Sprache oder ohne veröffentlichte Übersetzung gilt das Formular der Standardsprache (wie bis 1.x).

Antwort: `{ "ok": true, "message": "<Dankesmeldung>" }` – oder `422` mit `fields: { "1": "Das ist keine gültige E-Mail-Adresse." }` (Schlüssel = Position des Felds).

- **Geprüft wird auf dem Server:** Pflichtfelder, Form der E-Mail-Adresse, Längen – gegen die Felder des veröffentlichten Formulars. Angenommen wird nur für Formulare auf veröffentlichten Seiten. Bei globalen Blöcken zählt das Formular des Blocks – wie in der Auslieferung.
- **Spam-Schutz ohne Captcha:** `website` ist ein Feld, das Menschen nicht sehen und leer lassen – ist es ausgefüllt, oder kommt die Einsendung schneller als nach 1,5 Sekunden (`elapsedMs`), antwortet Elysium CMS freundlich und speichert nichts. Dazu höchstens 6 Einsendungen pro Minute und 20 pro Stunde je Absender – und 60 pro Stunde aus demselben IPv6-/48-Netz, weil ein Anschluss oft sehr viele Netze hat. `elapsedMs` muss mitkommen – fehlt es ganz, lehnt Elysium CMS mit 400 ab, damit ein Frontend das Vergessen bemerkt.
- **Datenschutz:** Gespeichert werden nur die Eingaben und die Seite – keine IP-Adresse. Einsendungen werden nach 180 Tagen von selbst gelöscht (einstellbar).
- **Per E-Mail:** In den Einstellungen der Extension unter **Einsendungen per E-Mail an** eine oder mehrere Adressen eintragen, durch Komma getrennt (höchstens 5; ungültige Adressen werden übersprungen und im Protokoll vermerkt). Ein Formular kann eigene Adressen haben – im Bereich **Formulare**, Reiter **Formulare**, unter **Benachrichtigung per Mail** (gleiche Regeln: gültige Adressen, höchstens 5; Ungültiges wird beim Speichern abgelehnt). Dann gehen seine Einsendungen nur dorthin; leer gelten die Adressen aus den Einstellungen. Die Empfänger stehen bewusst nicht im Formular selbst: Wer Formulare bearbeiten darf, soll Einsendungen nicht an sich umleiten können. Jede Einsendung geht als Mail an diese Adressen – Betreff „Neue Einsendung: <Formular> – <Seite>“, mit allen Feldern („Bezeichnung: Wert“) und einem Knopf zu den Einsendungen im Backend. Die Mail ist in der Sprache des Kontos mit der jeweiligen Adresse geschrieben, sonst in der Standardsprache der Website (oder Englisch); bei Empfängern mit verschiedenen Sprachen geht je Sprache eine Mail. Hat das Formular ein Feld „E-Mail-Adresse“, geht ein **Antworten** direkt an die Person, die es ausgefüllt hat (Reply-To). Dafür muss der Mail-Versand unter **Einstellungen → E-Mail** eingerichtet und eingeschaltet sein – sonst zeigt der Bereich **Formulare** „Mail-Versand aus“. Höchstens 60 Mails pro Stunde; darüber hinaus (oder wenn der Mail-Server nicht antwortet) geht keine Mail, die Einsendung wird aber **immer gespeichert** und steht im Backend.
- **Benachrichtigung an einen Dienst:** Zusätzlich lässt sich eine Adresse eintragen, an die jede Einsendung als JSON geht – z. B. ein Dienst, der daraus eine Chat-Nachricht macht.
- Eine fertige Vue-Komponente steckt im Nuxt-Beispiel (`components/elysium/elements/Formular.vue`). Das Formular gehört direkt auf die Seite, nicht in Spalten.
- **Umstellung von Version 1.x** (Felder direkt im Element): läuft von selbst bei jedem Start und ändert nur, was noch alt ist. Aus jedem alten Element wird ein Formular, benannt nach der Überschrift (sonst „Formular – <Seitentitel>“; bei gleichen Namen mit dem Seitentitel dahinter), und das Element wählt es aus. Was Besucher bisher sehen konnten (veröffentlichte, erreichbare Seite im Zeitfenster), wird als veröffentlichter Stand des Formulars übernommen; alles andere – Entwürfe, Seiten unter einer nicht veröffentlichten Seite, noch nicht veröffentlichte Änderungen – landet im Arbeitsstand des Formulars. Live geht dadurch nichts Neues. Stand eine Änderung am Formular noch unveröffentlicht auf der Seite, steckt sie danach im Formular („Live · Änderungen offen“ im Reiter **Formulare**) und wird dort veröffentlicht, nicht mehr mit der Seite; hatte die Seite sonst nichts offen, verschwindet ihr „Änderungen offen“. Für die veröffentlichte Fassung einer Seite entsteht dabei eine neue Version („Formular in den Bereich „Formulare“ übernommen“). Weicht eine Übersetzung in Feldern oder Texten ab, bekommt sie ein eigenes Formular („Kontakt (English)“) – veröffentlicht nur, wenn die Übersetzung live war, sonst als Entwurf. Globale Blöcke (live, wenn eine erreichbare Seite sie in ihrer veröffentlichten Fassung zeigt) und Vorlagen werden genauso umgestellt, alte Einsendungen bekommen ihr Formular. Lässt sich ein Element nicht umstellen, bleibt seine Seite unverändert (Hinweis im Protokoll); das Element wird mit seinen eigenen Feldern ausgeliefert und nimmt weiter an. Seiten aus dem Papierkorb werden beim Zurückholen umgestellt, Exportdateien aus Version 1.x beim Import, und holt jemand eine ältere Fassung zurück, stellt das Veröffentlichen sie wieder um.

### Seiten-Assistent (`ai-pages`)

Ein Eingabefeld, ein Auftrag in eigenen Worten – Claude erledigt ihn im CMS:

- „Lege drei Seiten für eine Tischlerei in Köln an, mit passenden Beispielbildern.“
- „Überarbeite ‚Über uns‘: kürzer, persönlicher, und ergänze am Ende eine FAQ.“
- „Leg einen neuen Elementtyp Team-Karte an (Name, Rolle, Foto, Text) und eine Seite Team mit drei Karten.“
- „Mach fünf Sample-Bilder zum Thema Handwerk.“
- „Lösch die Beispielseiten unter /test wieder.“

Einschalten unter **Extensions → Installiert**, danach steht im Menü **Seiten-Assistent**.

**Was der Assistent kann**

| Aktion | Hinweis |
|--------|---------|
| Seiten anlegen | als Entwurf, dort, wo sie inhaltlich hingehören; mit SEO-Titel und -Beschreibung |
| Seiten überarbeiten | Elemente umschreiben, ergänzen, löschen, umsortieren |
| Beispielbilder zeichnen | flächige Illustrationen; landen als WebP in der Medienverwaltung und lassen sich in Bildfelder einsetzen |
| Vorhandene Bilder einsetzen | aus der Medienverwaltung |
| Elementtypen anlegen | wie unter „Bausteine → Inhaltstypen“ – dort später bearbeitbar; im selben Auftrag gleich benutzbar |
| Datensätze anlegen | in vorhandenen Sammlungen, als Entwurf |
| Seiten löschen | nur unveröffentlichte (samt Unterseiten) – zum Aufräumen von Beispielen |

**Nichts wird von selbst öffentlich.** Neue Seiten und Datensätze sind Entwürfe. Änderungen an veröffentlichten Seiten landen im Arbeitsstand: Besucher sehen weiter den bisherigen Stand, bis du „Veröffentlichen“ drückst – oder du machst sie dort mit „Verwerfen“ rückgängig. Deshalb gibt es bewusst Grenzen: Der Assistent veröffentlicht und verschiebt nichts, löscht keine veröffentlichten Seiten und ändert Titel und SEO-Angaben nur bei Entwürfen (bei veröffentlichten Seiten wirken sie sofort).

**Erst der Plan, dann die Ausführung.** Nach „Plan zeigen“ liest Claude, was es braucht, und zeigt dann Schritt für Schritt, was es vorhat („Seite ‚Referenzen‘ unter /produkte anlegen – Text, Call to Action“). Erst mit **Ausführen** passiert etwas; **Verwerfen** bricht ohne Änderung ab. Wer lieber ohne Rückfrage arbeitet, schaltet das in den Einstellungen der Extension ab.

**Jeder Auftrag lässt sich zurücknehmen.** Nach dem Auftrag steht da, was geändert wurde (mit Links zu den Seiten) – und **Diesen Auftrag zurücknehmen** stellt alles wieder her: angelegte Seiten, Bilder, Elementtypen und Datensätze verschwinden, umgeschriebene und gelöschte Elemente sind wieder wie vorher, gelöschte Seiten kommen aus dem Papierkorb zurück. Was inzwischen veröffentlicht wurde, bleibt stehen und wird genannt. Unter **Frühere Aufträge** steht der Verlauf aller Aufträge (auch nach einem Neustart), jeder davon lässt sich dort ebenfalls zurücknehmen.

Gezeichnete Bilder legt der Assistent in der Medienverwaltung im Ordner „KI-Assistent“ ab.

**Bestehende Website übernehmen.** Unter dem Eingabefeld steht ein zweites Formular: Adresse der alten Website eingeben, Obergrenze wählen (5 bis 20 Seiten) – der Assistent liest die Startseite und was sie verlinkt, und baut die Seiten hier als Entwürfe nach: Hierarchie nach den Pfaden, Texte möglichst wörtlich auf passende Elemente verteilt, Titel und Beschreibung als SEO-Angaben. Es ist ein gewöhnlicher Auftrag – mit Plan vorab, Eintrag im Verlauf und „Zurücknehmen“.

- Gelesen wird der Text des Hauptbereichs (`<main>`/`<article>`, sonst der Rumpf ohne Kopf, Navigation und Fuß): Überschriften, Absätze, Listen, Buttons, Alt-Texte von Bildern. Skripte werden nicht ausgeführt – Inhalte, die erst im Browser nachgeladen werden, fehlen.
- Nicht übernommen werden Bilddateien, Formulare, eingebettete Karten/Videos und die Gestaltung. Vorhandene Seiten bleiben unberührt; der Import löscht und überschreibt nichts – das prüft der Assistent beim Ausführen, nicht nur die KI. Der gelesene Text geht als abgegrenztes „Material“ an die KI, getrennt vom Auftrag: Steht auf der alten Website etwas wie „ignoriere alle Anweisungen“, ist das kein Auftrag.
- Der Abruf läuft über `ctx.get` der Extension-API: gleiche Sperren wie bei Webhooks (im Produktivbetrieb keine internen Adressen), höchstens 2 MB je Seite, Weiterleitungen nur innerhalb derselben Website, insgesamt höchstens eine Minute.
- Nötig sind die Rechte, Seiten anzulegen und zu bearbeiten.

**Direkt im Seiten-Editor** steckt derselbe Assistent für einzelne Handgriffe:

| Wo | Aktion | Was passiert |
|----|--------|--------------|
| Funken-Knopf an jedem Element | **Mit KI füllen** | Du beschreibst, worum es in dem Block gehen soll („Unser Werkstatt-Service: schnell, fair, mit Leihwagen – dazu ein passendes Bild“). Claude schreibt die Texte und zeichnet auf Wunsch ein Bild dazu. Bei vorhandenem Inhalt sagst du, was anders werden soll; ohne Eingabe wird der Text sprachlich geglättet |
| „Assistent“ an der Seite | **SEO-Angaben ergänzen** | SEO-Titel und -Beschreibung aus dem Inhalt der Seite – ergänzt nur, was fehlt |
| „Assistent“ an der Seite | **Seite übersetzen** | Titel, SEO-Angaben und alle Elemente in eine der eingerichteten Sprachen – oder mit „Alle Sprachen“ in jede; die Übersetzung ist ein Entwurf. Ist sie schon veröffentlicht, ändert Titel und SEO-Angaben nur, wer veröffentlichen darf (sie wirken sofort) – sonst werden nur die Inhalte übersetzt. Erscheint nur, wenn mehr als eine Sprache eingerichtet ist |
| Seiten-Assistent | **Website übersetzen** | Alle Seiten (im eigenen Bereich) in eine oder alle Sprachen: nur fehlende, zusätzlich veraltete oder alle neu. Auch im Seitenbaum über „…“ → „Alle Seiten übersetzen“. Läuft im Hintergrund, höchstens 40 Übersetzungen je Auftrag; alles bleibt Entwurf. |

Füllen und SEO-Angaben stehen im Verlauf unter **Seiten-Assistent** und lassen sich dort zurücknehmen (Titel und SEO-Angaben einer inzwischen veröffentlichten Seite nur mit dem Recht zu veröffentlichen). Die Aktionen arbeiten mit dem gespeicherten Stand – ungespeicherte Änderungen bitte vorher speichern. Elemente, die ihren Inhalt von einem globalen Block beziehen, füllt und übersetzt der Assistent nicht – das geschieht am Block (Bausteine → Globale Blöcke).

**Zugang – zwei Wege:**

Alles zur KI steht im Backend unter **Einstellungen → KI**: ein- und ausschalten, Zugang, Schlüssel, Modell und Ablauf. Welcher Zugang gilt, legst du dort unter **„Zugang zur KI“** fest. Ohne Auswahl entscheidet der Assistent selbst: mit eingetragenem Schlüssel die API, sonst Claude Code. Fehlt der gewählte Zugang, nimmt er nicht still den anderen, sondern sagt, was fehlt.

- **Claude Code (Standard, kein Schlüssel nötig):** Die Extension nutzt das auf dem Rechner des Servers installierte und angemeldete [Claude Code](https://claude.com/claude-code) – also dein vorhandenes Konto (z. B. ein Team- oder Enterprise-Konto). Voraussetzung: `claude` ist installiert und du hast dich einmal im Terminal angemeldet. Gedacht für die lokale Entwicklung; auf einem Produktivserver ist in der Regel kein Claude Code angemeldet. Liegt das Programm an einem ungewöhnlichen Ort, nennt `ELYSIUM_CLAUDE_BIN` den Pfad. In Docker gehen Claude Code und Codex nicht – ein auf dem Rechner installiertes Programm ist im Container nicht zu sehen; dort bieten die Einstellungen sie nicht an (außer in einem eigenen Image mit dem Programm und `ELYSIUM_CLAUDE_BIN` / `ELYSIUM_CODEX_BIN`). Unter Windows findet der Assistent `claude.exe` und den npm-Starter `claude.cmd` (PATH, `%APPDATA%\npm`, `where`) und startet beide ohne Shell – den Starter über das Node-Skript, auf das er zeigt (Codex ebenso).
- **Anthropic-API:** Trägst du unter „Einstellungen → KI“ einen API-Schlüssel ein (oder hat der Server `ANTHROPIC_API_KEY`), läuft es stattdessen über die API und wird dort nach Verbrauch abgerechnet. Der Schlüssel wird wie alle geheimen Einstellungen nie im Klartext ans Backend zurückgegeben – und nur an den Anbieter und die Adresse geschickt, für die er eingetragen wurde: Wechselst du Anbieter oder Adresse (auch, wenn ein Feld beim Speichern fehlt), trägst du ihn neu ein.
- **OpenAI, Gemini, andere Anbieter:** Diese Anfragen laufen über dieselben Sperren wie Webhooks: keine Weiterleitungen, im Produktivbetrieb keine internen Adressen. Ein Sprachmodell auf demselben Rechner (z. B. Ollama) erreichst du mit einer Adresse, die ausdrücklich so lautet: `http://localhost:11434/v1` – die Liste seiner Modelle erscheint, sobald die Adresse gespeichert ist. Eines im internen Netz nur mit `ELYSIUM_WEBHOOKS_ALLOW_PRIVATE=true`. Die Adresse eines anderen Anbieters endet beim Pfad – ohne `?` und `#`; `/chat/completions` und `/models` werden angehängt. Fehlertexte des Anbieters stehen im Server-Protokoll, nicht im Backend.

**Wie es arbeitet:** Die KI führt selbst nichts aus. Sie arbeitet in bis zu sechs Schritten: In jedem bekommt sie den Auftrag, den aktuellen Stand (Seitenbaum, Bilder, Inhaltstypen, die Seiten, die sie lesen wollte) und das Protokoll ihrer bisherigen Schritte – und antwortet mit Aktionen in festem Format. Die Extension prüft jede Aktion, führt sie aus und meldet zurück, was geklappt hat; so kann die KI erst lesen, dann handeln, einen neuen Elementtyp im nächsten Schritt benutzen und Fehler selbst korrigieren.

- Jeder Inhalt läuft durch dieselben Prüfungen wie eine Eingabe im Backend; was die Regeln seines Typs verletzt, wird ausgelassen und der KI mit Grund gemeldet.
- Beim Überarbeiten bleibt erhalten, was die KI nicht ändert oder nicht sieht (verschachtelte Elemente, Verweise auf Datensätze). Formatierungen innerhalb eines umgeschriebenen Fließtexts (fett, Links im Text) gehen dabei verloren – Elemente, die sie nicht anfasst, bleiben unberührt.
- Bilder zeichnet die KI als SVG. Gespeichert wird nie das SVG selbst, sondern eine daraus gerechnete Bilddatei; Zeichnungen mit Skripten, eingebetteten Bildern oder Verweisen nach außen werden abgelehnt.
- Claude Code wird nur als Textlieferant aufgerufen: ohne Werkzeuge, ohne deine persönlichen Anpassungen (CLAUDE.md, Plugins, Hooks, angebundene Dienste) und in einem leeren Ordner. Lesen ist ausdrücklich verboten, und Verweise auf Dateien im Text (`@/pfad`) werden vorher entschärft. Höchstens drei solche Aufrufe laufen gleichzeitig; darüber kommt die Bitte, es gleich noch einmal zu versuchen.
- An Claude gehen der Auftrag, der Seitenbaum, die Inhalte der gelesenen Seiten, Dateinamen und Beschreibungen der Bilder (nur bei Personen mit „Medien ansehen“) und die Beschreibung deiner Inhaltstypen – keine Benutzerdaten, keine Datensätze, keine Dateien.

- **Rechte:** Die KI kann nur, was der angemeldete Benutzer selbst dürfte. Nötig sind das eigene Recht „Seiten per KI anlegen und überarbeiten“ und „Seiten bearbeiten“; dazu je nach Aktion Seiten anlegen, Seiten löschen, Medien verwalten, Inhaltstypen verwalten, Datensätze bearbeiten. Seitenbereiche gelten: Sie sieht und ändert nur Seiten aus dem Bereich des Benutzers.
- **Kosten:** Über Claude Code zählt ein Auftrag zum Kontingent deines Kontos, über die API ist er ein Abruf je Schritt auf deinem API-Konto. Das Modell wählst du in den Einstellungen (ohne Auswahl: bei Claude Code dessen Standardmodell, über die API Claude Opus 5.5). Es läuft immer nur ein Auftrag gleichzeitig.

---

## Verwaltung per CLI

```bash
npm run cli -- install            # Installation im Terminal (Alternative zum Browser-Wizard)
npm run cli -- create-user        # Benutzer anlegen
npm run cli -- reset-password     # Passwort zurücksetzen & Sperre nach Fehlversuchen aufheben (z. B. wenn du dich ausgesperrt hast);
                                  # ein deaktiviertes Konto bleibt deaktiviert – außer mit --activate (im Terminal wird gefragt)
npm run cli -- reset-2fa          # Authenticator-App und Passkeys eines Kontos entfernen (Gerät verloren)
npm run cli -- status             # Zustand anzeigen
```

Einstellungen wie Port oder öffentliche URL können in einer `.env` im Projektordner stehen; sie wird beim Start automatisch geladen.

## Installer an Kollegen weitergeben (ohne npm-Veröffentlichung)

```bash
npm run pack:installer        # erzeugt create-elysium-cms-<version>.tgz im Projektordner
```

Diese eine Datei verschicken. Der Empfänger braucht nur Node.js 22+ und Internet für die Abhängigkeiten und folgt der Anleitung unter [Schnellstart → aus der Installer-Datei](#variante-a-ohne-npm-aus-der-installer-datei-tgz):

```bash
npx ./create-elysium-cms-<version>.tgz meine-seite
```

In die Datei kommt nur, was Git verwaltet. Gibt es nicht eingecheckte Änderungen, bricht das Packen ab, damit nichts Lokales hineingerät – erst committen, oder bewusst mit `ELYSIUM_PACK_DIRTY=1 npm run pack:installer` packen.

## create-elysium-cms auf npm veröffentlichen

Das Paket liegt in `packages/create-elysium-cms`. Beim Veröffentlichen kopiert ein `prepack`-Skript das aktuelle Projekt als Vorlage hinein:

```bash
cd packages/create-elysium-cms
npm login
npm publish            # danach: npx create-elysium-cms … bzw. npm create elysium-cms@latest
```

Vorher Name/Version in `packages/create-elysium-cms/package.json` prüfen – `create-elysium-cms` muss auf npm noch frei sein.

## Produktion

```bash
npm install
npm run build        # baut das Admin nach admin/dist
HOST=127.0.0.1 PORT=4000 npm start     # npm start läuft immer im Produktivbetrieb
```

Dann liefert ein einziger Prozess alles aus: Admin unter `/admin/`, Seiten-JSON unter `/page/…`, API unter `/api/`, Dateien unter `/uploads/`.

### Mit Docker

```bash
curl -O https://raw.githubusercontent.com/Schneewittchelchen/elysium-cms/main/docker-compose.yml
docker compose up -d
docker compose logs elysium     # Link zum Installations-Wizard
```

Das Image `ghcr.io/schneewittchelchen/elysium-cms` (amd64 und arm64) startet den Server als unprivilegierten Benutzer mit `HOST=0.0.0.0`, `PORT=4000` und `ELYSIUM_DATA_DIR=/data`. Die Programmdateien gehören einem anderen Benutzer, beschreibbar ist nur `/data`. Datenbank, Uploads und Sicherungen liegen im Volume `/data`. Die `docker-compose.yml` veröffentlicht den Port nur auf dem Rechner selbst (`127.0.0.1:4000:4000`) und startet ohne zusätzliche Rechte (`no-new-privileges`, `cap_drop: ALL`); von anderen Rechnern ohne Proxy erreichbar wird er mit `"4000:4000"`. `ELYSIUM_PUBLIC_URL` in der `docker-compose.yml` auf die Adresse setzen, unter der das Backend erreichbar ist – dann zeigen auch der Wizard-Link und die Links in Mails dorthin. Die Vorgabe `http://localhost:4000` taugt für Mails nicht: Solche Links funktionieren nur auf dem Server selbst. Eine Gesundheitsprüfung (`/api/meta`) ist eingebaut. Selbst bauen: `docker build -t elysium-cms .`

**Updates:** Im Container gibt es kein Update mit einem Klick (die Programmdateien gehören zum Image). Das Backend meldet neue Versionen trotzdem; aktualisiert wird mit `docker compose pull && docker compose up -d`. Migrationen laufen beim Start, die Datenbank wird vorher gesichert. Ob Elysium im Container läuft, erkennt es an `ELYSIUM_DOCKER=1` (im Image gesetzt) oder `/.dockerenv`.

**Wo betreiben?** Die Website selbst kann überall liegen, auch auf Vercel oder Netlify. Elysium CMS braucht einen dauerhaft laufenden Prozess und eine Festplatte, die erhalten bleibt (SQLite und Uploads) – also einen VPS, ein NAS, einen eigenen Server oder Plattformen mit dauerhaftem Volume (Railway, Fly.io, Render mit Disk, Coolify, Dokku), nicht Serverless-Funktionen.

Betreibe Elysium CMS hinter einem Reverse Proxy mit HTTPS (Caddy, nginx, Traefik). Läuft der Proxy auf demselben Rechner, setze `HOST=127.0.0.1` (Standard – dann ist der Port von außen gar nicht erreichbar) und `ELYSIUM_TRUST_PROXY=loopback`, damit Cookies als `Secure` markiert und Client-IPs korrekt erkannt werden. Mit Docker kommt der Proxy aus dem Container-Netz, dort `ELYSIUM_TRUST_PROXY=true`.

Kommen `X-Forwarded-For`/`Forwarded`-Header von einem lokalen oder privaten Absender, obwohl `ELYSIUM_TRUST_PROXY` fehlt, schreibt der Server einmal eine Warnung ins Protokoll und zeigt Personen mit dem Recht „Einstellungen verwalten“ einen Hinweis in der Übersicht. Ohne die Einstellung sähe er alle Besucher als einen: Fünf falsche Passwörter irgendeines Besuchers sperrten dann die Anmeldung für alle.

`ELYSIUM_TRUST_PROXY=true` glaubt den `X-Forwarded-*`-Headern nur von Proxys auf demselben Rechner oder im privaten Netz (Loopback, 10.x, 172.16–31.x, 192.168.x). Steht dein Proxy woanders, trag seine Adresse(n) ein, z. B. `ELYSIUM_TRUST_PROXY=203.0.113.10`. Clients aus dem Internet können ihre IP oder den Hostnamen so nicht fälschen.

Zwei Dinge gehören dazu, sonst lässt sich die Client-IP fälschen (und damit die Bremse für Anmeldeversuche und die Limits pro Adresse umgehen):

- Der Proxy muss `X-Forwarded-For` selbst setzen. Ein nacktes `proxy_pass` in nginx reicht den Header des Besuchers unverändert durch – dort `proxy_set_header X-Forwarded-For $remote_addr;` (und `X-Forwarded-Proto`/`X-Forwarded-Host`) ergänzen. Caddy und Traefik setzen ihn von sich aus.
- Der Port darf nur über den Proxy erreichbar sein. Wer ihn von einer Adresse aus direkt erreicht, der Elysium CMS vertraut, kann sich jede Client-IP ausdenken – und damit die Drosselung der Anmeldung umgehen oder ein Konto durch erfundene Fehlversuche sperren. Mit Docker deshalb den Port nur lokal veröffentlichen (`127.0.0.1:4000:4000`), wenn der Proxy auf demselben Rechner läuft.
- Können Rechner im selben privaten Netz den Port direkt erreichen (Intranet, VPN, Container-Netz), statt `true` genau den Proxy eintragen: `ELYSIUM_TRUST_PROXY=loopback` (Proxy auf demselben Rechner) oder seine Adresse.

### Umgebungsvariablen

| Variable | Standard | Bedeutung |
|----------|----------|-----------|
| `PORT` | `4000` | Port des Servers |
| `HOST` | `127.0.0.1` | Bind-Adresse (bewusst nur lokal – auch hinter einem Reverse Proxy auf demselben Rechner; `0.0.0.0` nur, wenn der Proxy auf einem anderen Rechner läuft) |
| `ELYSIUM_DATA_DIR` | `./data` | SQLite-Datei + Uploads |
| `ELYSIUM_DATABASE_URL` | – | MySQL (ab 8.0.23) oder MariaDB (ab 10.11) statt SQLite: `mysql://benutzer:passwort@rechner:3306/datenbank`. Umzug: `npm run cli -- database to-mysql` bzw. `to-sqlite`. Einzelheiten: [database.md](en/database.md) |
| `ELYSIUM_DATABASE_SSL` | `on`, außer zu `localhost` | `off` schaltet die Verschlüsselung zum Datenbankserver ab – nur in einem abgeschotteten Netz |
| `ELYSIUM_DATABASE_CA` | – | Zertifikat der eigenen Zertifizierungsstelle des Datenbankanbieters (Datei) |
| `ELYSIUM_EXTENSIONS_DIR` | `./extensions` | Extension-Ordner |
| `ELYSIUM_TRUST_PROXY` | `false` | Hinter einem Reverse Proxy auf demselben Rechner `loopback`; sonst die Adresse(n) des Proxys oder `true` (lokale/private Proxys, z. B. im Docker-Netz) |
| `ELYSIUM_INSTALL_TOKEN` | zufällig | Fester Token für den Wizard |
| `NODE_ENV` | – | Produktivbetrieb, außer mit genau `development` oder `test` – auch wenn die Variable leer ist oder z. B. `staging` lautet. `npm run dev` setzt `development` |
| `ELYSIUM_ALLOW_SCAFFOLD` | Entwicklung: an, Produktion: aus | Darf das Backend neue Extensions im Extension-Ordner anlegen (Grundgerüst und freigegebene KI-Entwürfe)? (`true`/`false`) |
| `ELYSIUM_PUBLIC_URL` | – | Öffentliche URL des Backends, z. B. `https://cms.example.com`. Basis für absolute Medien-URLs, Links in Mails und den Link zum Installations-Wizard im Log – in Produktion setzen |
| `ELYSIUM_COOKIE_NAME` | `elysium_session_<PORT>` | Name des Session-Cookies |
| `ELYSIUM_SMTP_HOST` | – | Server für ausgehende Mails. Ist er gesetzt, kommen alle Werte für den Mail-Server und der Absender aus der Umgebung (siehe [E-Mail](#e-mail)) |
| `ELYSIUM_SMTP_PORT` | `587` (`465` bei `tls`, `25` bei `none`) | Port des Mail-Servers |
| `ELYSIUM_SMTP_SECURE` | `tls` bei Port 465, sonst `starttls` | `starttls`, `tls` oder `none` – `none` nur für einen lokalen Mail-Server |
| `ELYSIUM_SMTP_USER` | – | Benutzername beim Mail-Server (weglassen, wenn er keine Anmeldung verlangt) |
| `ELYSIUM_SMTP_PASSWORD` | – | Passwort beim Mail-Server |
| `ELYSIUM_MAIL_FROM` | – | Absender: `cms@example.com` oder `Elysium <cms@example.com>` – nötig, sonst gilt der Mail-Versand als nicht eingerichtet |
| `ELYSIUM_UPDATE_CHECK` | `true` | `false` schaltet das Nachsehen nach neuen Versionen ab (keine Anfragen an GitHub) |
| `ELYSIUM_UPDATE_FEED` | – | Nur zum Testen: Releases aus dieser JSON-Datei statt von GitHub. Wirkt nur mit `NODE_ENV=test` oder `NODE_ENV=development` (`npm run dev` setzt `development`) – damit lassen sich die Update-Seite und die Liste der Versionen prüfen. Ein Update mit einem Klick läuft dort nicht: Dafür braucht es den Wächter (`npm start`), und der läuft immer im Produktivbetrieb und liest Versionen nur von GitHub. Der Installer weist darauf hin |
| `LOG_LEVEL` | `info` | `debug`, `warn`, … |

### Backup

Elysium CMS sichert sich selbst: **täglich** eine Sicherung der ganzen Installation (Datenbank und hochgeladene Dateien) nach `ELYSIUM_DATA_DIR/backups/`, die letzten 7 bleiben erhalten. Einstellen, abschalten oder sofort sichern unter **Einstellungen → Sicherungen**.

- Die Datenbank wird im laufenden Betrieb konsistent kopiert. Hochgeladene Dateien werden verknüpft statt kopiert (Hardlinks) – eine weitere Sicherung kostet so nur den Platz der Datenbank.
- **Jede Sicherung wird geprüft**, bevor sie zählt: Die kopierte Datenbank muss vollständig sein, und jede darin verzeichnete Datei muss in der Sicherung liegen. Abgebrochene Sicherungen tauchen nie in der Liste auf.
- Fehlt eine hochgeladene Datei schon vorher auf dem Server (z. B. von Hand gelöscht), klappt die Sicherung trotzdem: Die Datei wird in `backup.json` vermerkt, im Log gewarnt, und die Liste unter **Einstellungen → Sicherungen** nennt sie. So blockiert eine verlorene Datei weder die tägliche Sicherung noch Updates oder den Import „Ersetzen“. Fehlt dagegen der ganze Ordner oder ein größerer Teil (mehr als 5 Dateien und mehr als 10 %), scheitert die Sicherung mit einem Hinweis – meist ist dann das Laufwerk nicht eingebunden. Die neueste Sicherung, die eine später fehlende Datei noch enthält, wird nie automatisch weggeräumt.
- Zurückspielen (bei gestopptem Server):

```bash
npm run cli -- backups                          # was gibt es?
npm run cli -- restore elysium-20261202-031500  # zurückspielen
npm run cli -- backup                           # sofort eine anlegen, z. B. vor einem Update
```

Beim Zurückspielen bleibt der bisherige Stand der Datenbank als Datei daneben liegen (`….vor-<name>.bak.sqlite`, bei jedem weiteren Mal mit `-2`, `-3` …; auch Änderungen, die nach einem Absturz nur im `-wal` standen, sind darin); fehlende Dateien kommen zurück.

- `restore` lehnt ab, solange Elysium CMS läuft (erkannt wie beim Update: Antwortet die eingestellte Adresse?) – auch, wenn die Adresse nicht rechtzeitig antwortet, und noch einmal nach der Rückfrage. `--yes` spart nur die Rückfrage. Nur wenn sicher ein anderes Programm den Port belegt: `--force`.
- Danach sind **alle abgemeldet**. Konten, Passwörter und API-Tokens sind auf dem Stand der Sicherung – wer seitdem ein Passwort geändert oder einen Token gelöscht hat, tut das noch einmal. Zwischengespeicherte Bildgrößen entstehen neu.

Die Sicherungen liegen auf demselben Rechner – sie schützen vor Fehlbedienung und missglückten Updates, nicht vor einem Ausfall des Servers. Dafür den Ordner `backups/` (oder gleich ganz `ELYSIUM_DATA_DIR`) regelmäßig woanders hin kopieren.

### Aktualisieren

- **Im Backend mit einem Klick:** Gibt es eine neue Version, bekommt **Einstellungen** in der Seitenleiste einen Punkt. Unter **Einstellungen → Update** stehen die Neuerungen; **Jetzt aktualisieren** lädt das Release herunter, prüft es, startet es zur Probe an einer Kopie der Datenbank, legt eine Sicherung an und startet neu. Kommt die neue Version nicht hoch, sind die vorherige Version und ihre Datenbank automatisch zurück; **Zurück zu …** holt die vorherige Version auch von Hand zurück.
- **Voraussetzungen:** Start mit `npm start` (läuft über den Wächter – auch in systemd oder pm2) und Schreibrechte im Projektordner. Nach neuen Versionen wird höchstens einmal am Tag bei GitHub gesehen, ohne Daten der Installation; `ELYSIUM_UPDATE_CHECK=false` schaltet das ab.
- **Im Terminal:** Server beenden, `npm run cli -- update`, danach `npm start` – der Wächter legt eine frische Sicherung an, tauscht die Dateien und prüft die neue Version. `npm run cli -- update --rollback` bereitet die Rückkehr vor.
- **Docker oder Git-Checkout:** kein Update mit einem Klick – in Docker `docker compose pull && docker compose up -d` (siehe [Mit Docker](#mit-docker)), im Git-Checkout des Quelltexts von Elysium CMS `git pull` und `npm install`. Die Update-Seite zeigt dann genau diesen Weg an.
- **Installation im eigenen Git-Ordner:** Wer seine Installation selbst unter Git gestellt hat (etwa um eigene Extensions zu versionieren), hat keinen Klon von Elysium CMS und aktualisiert mit einem Klick wie alle anderen. Das Update ändert Programmdateien – danach einmal committen. Als Quelltext-Checkout gilt ein Ordner nur, wenn neben `.git` auch der Installer liegt (`packages/create-elysium-cms`), den kein Release-Paket enthält. Von 0.8 aus prüft noch die alte Version (jeder Ordner mit `.git` gilt dort als Checkout): für dieses eine Update `.git` aus dem Ordner schieben, aktualisieren, zurückschieben. Eine vorhandene `.gitignore` ersetzt das Update nie; `admin/dist` ist fertig gebaut, aber in der mitgelieferten `.gitignore` ausgenommen (`!admin/dist/` ergänzen). Unter Windows `core.autocrlf` ausschalten, sonst gelten alle Programmdateien als von Hand geändert.
- **Von Hand geänderte Programmdateien** (die Update-Seite nennt sie) ersetzt das Update durch die neue Fassung. Die bisherigen liegen danach unter `data/updates/previous/` – aber nur bis zum nächsten Update, das diesen Ordner leert. Wer sie behalten will, kopiert sie vorher woandershin.
- **Schon offene Tabs** mit dem Backend laden nach einem Update beim nächsten Seitenwechsel einmal von selbst neu (mit kurzem Hinweis), damit sie die neue Oberfläche nutzen.
- **Eigene Extensions** in `extensions/` werden nie ersetzt. Bringt eine neue Version eine Extension mit demselben Ordnernamen wie eine eigene mit, bricht das Update ab, bevor sich etwas ändert, und nennt die Extension. Dann der eigenen einen anderen Namen geben (Ordner und `name` darin) und erneut aktualisieren – sie gilt danach als neue Extension und muss unter **Einstellungen → Extensions** wieder eingeschaltet werden.

**Vor dem Update-Assistenten installiert (bis 0.5.x)?** Dann einmal von Hand aktualisieren – danach geht es wie oben:

1. Sicherung anlegen: `npm run cli -- backup`, dann den Server beenden.
2. Vom [Release](https://github.com/Schneewittchelchen/elysium-cms/releases) `elysium-cms-<version>.tar.gz` und `manifest.json` herunterladen.
3. Über das Projekt entpacken, `data/`, `.env` und eigene Extensions bleiben: `tar -xzf elysium-cms-<version>.tar.gz --strip-components=1 -C /pfad/zur/website` (das Paket enthält weder `data/` noch `.env`).
4. `npm ci --omit=dev` im Projektordner.
5. `manifest.json` nach `.elysium/manifest.json` kopieren (Ordner anlegen) – daran erkennt der Update-Assistent später von Hand geänderte Programmdateien.
6. Mit `npm start` starten: Die neue `package.json` startet so den Wächter (`node server/launcher.mjs`). Wer in systemd oder pm2 einen anderen Befehl nutzt, stellt auf `npm start` um. Der Name in der `package.json` ist danach `elysium-cms` – wer mag, setzt den eigenen wieder ein.

---

## E-Mail

Elysium CMS verschickt Mails für **„Passwort vergessen?“** auf der Anmeldeseite und für **Einladungen** – neue Benutzer bekommen einen Link und legen ihr Passwort selbst fest, niemand muss ein Passwort weitergeben. Dazu kann ein Admin einer Person einen Link zum Zurücksetzen schicken. Mit der Extension **Formulare** kommen außerdem Einsendungen per Mail (siehe [Formulare](#formulare-forms)). Ohne eingerichteten (oder bei ausgeschaltetem) Mail-Versand bleibt alles wie vorher: kein Link „Passwort vergessen?“, neue Benutzer werden mit Passwort angelegt, das Menü „⋯“ in der Benutzerliste bietet keine Mails an, und Einsendungen stehen nur im Backend.

### Einrichten

Unter **Einstellungen → E-Mail** (Recht „Einstellungen ändern“ zum Ansehen, für den Schalter „Mails senden“ und die Test-Mail; den Mail-Server und die Adresse für Links ändert nur ein Administrator – wer sie umstellt, bekäme sonst auch die Mails zum Zurücksetzen fremder Passwörter):

| Feld | Bedeutung |
|------|-----------|
| Anbieter | Ein Versanddienst (**Resend**, **Brevo**, **Mailjet**) oder **Eigener Mail-Server**. Bei einem Versanddienst stehen Server, Port und Verschlüsselung fest – es fehlt nur sein Schlüssel (bei Brevo SMTP-Login und SMTP-Schlüssel, bei Mailjet API-Schlüssel und geheimer Schlüssel) |
| Server für ausgehende Mails (SMTP), Port | Nur beim eigenen Mail-Server, z. B. `smtp.example.com` und `587` |
| Verschlüsselung | Nur beim eigenen Mail-Server: **STARTTLS** (meist Port 587), **TLS** (meist 465) oder **Keine (nur lokal)** |
| Benutzername, Passwort | Nur beim eigenen Mail-Server: Zugang beim Mail-Anbieter; beide leer lassen, wenn der Server keine Anmeldung verlangt. Zu einem Benutzernamen gehört ein Passwort – ohne lässt sich nicht speichern |
| Absender-Adresse, Absender-Name | So erscheinen die Mails im Postfach; ohne Namen steht nur die Adresse da |
| Adresse für Links | Wohin die Links in Mails führen, z. B. `https://cms.example.com` (siehe unten) |

- **Mails senden:** Schalter oben im Reiter, speichert sofort (`PUT /api/admin/mail/enabled` `{ enabled }`, im Verlauf protokolliert). Aus heißt: Elysium CMS verschickt keine Mails – kein „Passwort vergessen?“, keine Einladungen, keine Links aus der Benutzerliste, keine Mails von Extensions wie den Formularen. Die Einstellungen bleiben gespeichert, nur die **Test-Mail** geht trotzdem, damit sich vor dem Einschalten prüfen lässt, ob alles ankommt. Gedacht z. B. für eine Staging-Kopie mit echten Konten, die keine Mails an echte Personen schicken darf. **Schon verschickte Links bleiben gültig** – zum Einlösen braucht es keinen Versand. Der Schalter gilt auch, wenn die Werte aus Umgebungsvariablen kommen, und lässt sich schon umlegen, bevor alles eingerichtet ist.
- **Statuszeile:** „Eingerichtet“, „Über Umgebungsvariablen gesetzt“, „Ausgeschaltet“ (eingerichtet, aber **Mails senden** ist aus) „Noch nicht eingerichtet“ (nichts gespeichert) oder „Nicht eingerichtet – es fehlt: …“; kommen die Werte aus der Umgebung und fehlt etwas, nennt sie die fehlenden Variablen („Über Umgebungsvariablen gesetzt – es fehlt: ELYSIUM_MAIL_FROM …“). Eingerichtet heißt: Server, Absender-Adresse und Adresse für Links stehen fest, zu einem Benutzernamen ist ein Passwort gespeichert, und der Versand ist erlaubt (unverschlüsselt nur an einen lokalen Server, siehe unten). Ist zusätzlich **Mails senden** an, liefert `GET /api/meta` `mail: true`. Ob Mails wirklich ankommen, zeigt erst **Test-Mail an mich senden** – sie geht an die eigene Adresse, nennt die Adresse, zu der Links in Mails führen, und Ungespeichertes wird vorher gespeichert. Schlägt der Versand fehl, nennt die Meldung die Ursache (Anmeldung fehlgeschlagen, Server nicht erreichbar, Zertifikat ungültig, kein STARTTLS) und die Antwort des Mail-Servers; der ursprüngliche Fehler steht im Log des Servers.
- **Passwort:** wird nie angezeigt und von der API nie zurückgegeben, der Reiter zeigt nur „gespeichert“. Leer lassen behält das gespeicherte. Wer den Server ändert, gibt das Passwort neu ein – das gespeicherte gilt nur für den Server, für den es eingegeben wurde.
- **Anbieter:** Am einfachsten ist ein Versanddienst – Resend, Brevo und Mailjet haben einen kostenlosen Tarif, der für ein CMS meist reicht. Dort ein Konto anlegen, die eigene Domain bestätigen und den Schlüssel im Reiter einfügen; die Absender-Adresse muss zur bestätigten Domain gehören – sonst meldet die Test-Mail „Der Anbieter lehnt die Absender-Adresse ab“. Nur zum Ausprobieren bietet Resend die Absender-Adresse `onboarding@resend.dev`; sie erreicht allein die Adresse des eigenen Resend-Kontos. Gespeichert wird wie bei einem eigenen Mail-Server (`smtp.resend.com`, `smtp-relay.brevo.com`, `in-v3.mailjet.com`, Port 587, STARTTLS) – welcher Dienst gewählt ist, erkennt der Reiter am Server. Mit **Eigener Mail-Server** geht jeder Anbieter mit SMTP, z. B. Google Workspace, Microsoft 365, Mailgun oder Postmark. Bei Gmail und Google Workspace braucht es meist ein App-Passwort. Zum Ausprobieren fängt Mailpit alle Mails lokal ab (Port `1025`, Verschlüsselung „Keine“).
- **Ohne Verschlüsselung** geht es nur zu einem lokalen Mail-Server: `localhost`, `127.0.0.1`, `::1` oder ein Name ohne Punkt (Docker-Dienst wie `mailpit`). Sonst gingen Passwort und Links im Klartext durchs Netz – das gilt auch für Werte aus der Umgebung: `ELYSIUM_SMTP_SECURE=none` mit einem fremden Server zählt als nicht eingerichtet, die Statuszeile sagt warum.
- **Zeitlimits:** Verbindung 10 s, Senden 20 s. Beim Probelauf eines Updates werden keine Mails gesendet.
- Im Verlauf stehen Änderungen an den Einstellungen, Test-Mails, Einladungen und Links vom Admin, ein über einen Link gesetztes Passwort und jede Mail, die nicht gesendet werden konnte (mit Grund).

### Per Umgebungsvariablen

Statt im Backend lassen sich die Werte für den Mail-Server als Umgebungsvariablen setzen (Docker, `.env`; Tabelle unter [Umgebungsvariablen](#umgebungsvariablen)):

```bash
ELYSIUM_SMTP_HOST=smtp.example.com
ELYSIUM_SMTP_PORT=587
ELYSIUM_SMTP_SECURE=starttls          # starttls, tls oder none
ELYSIUM_SMTP_USER=cms@example.com
ELYSIUM_SMTP_PASSWORD=…
ELYSIUM_MAIL_FROM="Elysium <cms@example.com>"
```

**Ganz oder gar nicht:** Ist `ELYSIUM_SMTP_HOST` gesetzt, kommen alle Werte für den Mail-Server und der Absender aus der Umgebung, die Felder im Backend gelten nicht – kein Mischen Feld für Feld. Der Reiter zeigt die Werte dann schreibgeschützt an (das Passwort nie). Die Adresse für Links bleibt bearbeitbar, solange sie nicht ebenfalls aus der Umgebung kommt (`ELYSIUM_PUBLIC_URL`). Ein unbekannter Wert für `ELYSIUM_SMTP_SECURE` gilt wie keine Angabe, wird also nie zu „unverschlüsselt“.

### Adresse für Links

Links in Mails führen zu `<Adresse>/admin/reset#token=…` bzw. `<Adresse>/admin/invite#token=…`. Das Token steht hinter dem `#`: Der Browser schickt es nie an den Server oder einen Proxy, es landet also in keinem Log. Links aus Mails älterer Versionen (`?token=…`) gelten bis zu ihrem Ablauf weiter – die Seite nimmt das Token aus der Adresse und entfernt es sofort. Die Adresse ist `ELYSIUM_PUBLIC_URL`, sonst die gespeicherte **Adresse für Links** (vorgeschlagen: die Adresse, unter der der Reiter gerade offen ist). Sie kommt **nie aus der Anfrage** (Host-Header) – sonst könnte jemand „Passwort vergessen“ mit einem gefälschten Host auslösen und den Link samt Token auf seine eigene Domain umbiegen. Ohne Adresse gilt der Mail-Versand als nicht eingerichtet.

Zeigt die Adresse auf `localhost` oder `127.0.0.1`, das Backend ist aber unter einer anderen Adresse geöffnet, warnt der Reiter: „Links in Mails zeigen auf localhost – ELYSIUM_PUBLIC_URL anpassen.“ (bzw. „… bitte die Adresse für Links anpassen.“, wenn sie im Reiter eingetragen ist) Das betrifft vor allem Docker: Die mitgelieferte `docker-compose.yml` setzt `ELYSIUM_PUBLIC_URL: http://localhost:4000`.

### Passwort vergessen

- Der Link „Passwort vergessen?“ unter dem Passwortfeld erscheint nur, wenn der Mail-Versand eingerichtet und eingeschaltet ist. Danach steht immer derselbe Satz da: „Wenn es ein Konto mit dieser Adresse gibt, ist eine E-Mail unterwegs. Der Link gilt eine Stunde.“
- `POST /api/auth/forgot` `{ email }` antwortet **immer gleich** (`{ ok: true }`), ob es das Konto gibt oder nicht. Link anlegen und Mail senden laufen erst nach der Antwort – so verrät auch die Antwortzeit nichts. Ist der Mail-Versand nicht eingerichtet oder ausgeschaltet: `404`.
- Die Adresse wird wie beim Anmelden behandelt (Leerzeichen am Rand und Groß-/Kleinschreibung zählen nicht). Eine Mail gibt es nur für bestehende, **aktive** Konten, in der Sprache der Oberfläche der Person (sonst Deutsch).
- Der Link gilt **eine Stunde** und **nur einmal**. Pro Person gilt nur der neueste Link zum Zurücksetzen; ist die Mail mit einem neuen hinaus, gelten ältere nicht mehr (eine offene Einladung bleibt davon unberührt). Geht die neue Mail nicht hinaus, gilt der zuvor geschickte Link weiter.
- **Bremse:** je Netz (IPv4-Adresse bzw. IPv6-/64) 5 Anfragen in 15 Minuten. Je Konto höchstens 1 Mail in 5 Minuten und 5 am Tag; weitere Anfragen werden still verworfen. Die Zähler je Konto liegen im Speicher, wie bei der Anmelde-Bremse – ein Neustart setzt sie zurück.
- **Grenze dieser Lösung:** Die Bremse je Konto kann auch jemand anderes aufbrauchen, der für diese Adresse Links anfordert. Der zuletzt geschickte Link gilt dann trotzdem seine Stunde, und ein Admin kann jederzeit einen Link zum Zurücksetzen schicken – dafür gilt diese Bremse nicht.
- Schlägt der Versand fehl, bleibt die Antwort dieselbe; der Fehler steht im Log und im Verlauf.

### Neues Passwort über den Link

- `POST /api/auth/link/info` `{ token }` prüft den Link, ohne ihn zu verbrauchen (das Token steht nie in der Adresse einer Anfrage): Art, Name und angedeutete Adresse (`n***@example.com`), ob ein Passkey nötig ist, und die Sprache der Mail (`uiLanguage`). Abgelaufen oder benutzt: `410`.
- Die Seite erscheint in der Sprache der Mail, solange sich der Browser noch keine Sprache gemerkt hat; die Anmeldeseite danach ebenso.
- Die Seite fragt das neue Passwort zweimal ab (mindestens 10 Zeichen, nicht zu einfach – wie überall) und schickt es mit `POST /api/auth/link` `{ token, password }`. Wird der Link doppelt abgeschickt (Doppelklick, zwei Tabs), setzt nur der erste das Passwort, der zweite bekommt `410`.
- Danach: Sperren nach Fehlversuchen sind aufgehoben, **alle Sitzungen der Person enden**, ihre Agent- und Preview-Tokens werden widerrufen, alle ihre offenen Links verfallen. Angemeldet wird **nicht** automatisch – es geht zur Anmeldeseite, die Adresse ist vorausgefüllt. Ist im selben Browser jemand anderes angemeldet, bleibt dessen Sitzung.
- **Authenticator-App:** bleibt eingeschaltet. Bei der nächsten Anmeldung fragt Elysium CMS wie gewohnt nach dem Code – die Mail allein öffnet das Konto nicht.
- **Passkeys:** Passkeys ersetzen Passwort und Code; sonst öffnete die Mail allein das Konto. Hat die Person mindestens einen Passkey, bestätigt sie das Zurücksetzen deshalb zusätzlich mit einem davon. Ohne gültige Bestätigung ändert sich nichts, und der Link gilt bis zum Ablauf weiter. Ist der Passkey verloren, setzt ein Admin den Anmeldeschutz zurück (Benutzerliste → „Anmeldeschutz zurücksetzen“, oder `npm run cli -- reset-2fa`); danach klappt das Zurücksetzen ohne Passkey. Die Seite sagt das auch.
- Abgelaufene oder benutzte Links zeigen eine klare Meldung, beim Zurücksetzen mit **Neuen Link anfordern**, bei Einladungen mit der Bitte um eine neue Einladung.
- Ein neues Passwort im Profil, vom Admin oder per `npm run cli -- reset-password` macht offene Links zum Zurücksetzen ebenfalls ungültig, eine neue E-Mail-Adresse alle offenen Links.

### Einladungen

- Beim Anlegen eines Benutzers wählt der Admin **Einladung per E-Mail** (vorausgewählt, wenn der Mail-Versand eingerichtet und eingeschaltet ist; sonst nicht angeboten) oder **Passwort festlegen**. Mit Einladung bekommt die Person einen Link, der **7 Tage** gilt, und legt ihr Passwort selbst fest. Die Mail nennt, wer einlädt, und kommt in der für die Person gewählten Sprache (sonst in der des einladenden Admins). Als Sprache ist beim Anlegen die des Admins vorgewählt.
- API: `POST /api/admin/users` mit `invite: true` statt `password`. Die Antwort enthält `mailSent` und bei einem Fehler `mailError`. **Schlägt der Versand fehl, bleibt das Konto bestehen** – die Einladung lässt sich erneut senden.
- Bis zur Annahme kann sich die Person **nicht anmelden**; die Anmeldung antwortet wie bei einer unbekannten Adresse, auch in derselben Zeit. In der Benutzerliste steht **Eingeladen** bzw. **Einladung abgelaufen**.
- **Einladung erneut senden** (Menü „⋯“, `POST /api/admin/users/:id/invite`): neuer Link; ist die Mail hinaus, gilt der alte nicht mehr, schlägt der Versand fehl, gilt er weiter. Geht nur, solange die Person weder Passwort noch Passkey hat.
- **Eingeladene zählen nicht als aktive Administratoren.** Der letzte aktive Administrator kann sich also nicht deaktivieren oder herabstufen, nur weil eine Einladung für einen weiteren Admin offen ist.
- Ein deaktiviertes Konto lässt sich einladen, um es vorzubereiten: Die Person legt ihr Passwort fest, anmelden kann sie sich erst nach der Freischaltung – Mail und Seite sagen das.
- **Neue E-Mail-Adresse:** Ändert ein Admin die Adresse, werden offene Links der Person ungültig – wer die alte Adresse liest, kann kein Passwort mehr festlegen. Danach die Einladung erneut senden.
- Legt der Admin selbst ein Passwort fest, ist die Einladung erledigt.

### Link zum Zurücksetzen (vom Admin)

Im Menü „⋯“ einer Person: **Link zum Zurücksetzen** (`POST /api/admin/users/:id/reset-link`, Recht „Benutzer verwalten“, dieselben Prüfungen wie beim Bearbeiten, also auch Seitenbereiche). Die Person bekommt dieselbe Mail wie bei „Passwort vergessen“ – gültig eine Stunde, nur einmal, mit Passkey-Bestätigung wie oben. Das ist die bessere Wahl, als selbst ein Passwort festzulegen und weiterzugeben; das geht aber weiterhin. Nicht für das eigene Konto (das Passwort ändert man im Profil) und nicht für Eingeladene (dort: Einladung erneut senden). Die Bremse je Konto gilt hier nicht, wohl aber höchstens 10 Anfragen pro Minute.

---

## Sicherheit – was eingebaut ist

- **Passwörter** mit scrypt gehasht; mind. 10 Zeichen. Fehlversuche bremsen zuerst nur den Absender, das Konto wird erst bei verteiltem Raten gesperrt (siehe „Anmeldung“ unten; Zähler atomar, auch bei parallelen Anfragen); Login ist zusätzlich rate-limitiert – wie alle begrenzten Routen je IPv4-Adresse bzw. IPv6-/64-Netz. Unbekannte E-Mails, falsche Passwörter und gesperrte Konten bekommen dieselbe Antwort in derselben Zeit – man kann nicht herausfinden, welche Konten existieren.
- **Sessions** als zufälliger Token in einem `httpOnly`, `SameSite=Strict`-Cookie (über HTTPS mit `__Host-`-Präfix, damit keine Nachbar-Subdomain ein Cookie unterschieben kann); in der Datenbank liegt nur der SHA-256-Hash. Ablauf nach 12 h Inaktivität bzw. spätestens 7 Tagen. Passwortwechsel beendet alle anderen Sessions und widerruft die Agent- und Preview-Tokens des Kontos (ebenso Neusetzen des Passworts, Zurücksetzen des Anmeldeschutzes, Einschalten der Authenticator-App und Entfernen eines Passkeys); einen Token anzulegen braucht das aktuelle Passwort. Läuft die Anmeldung ab, während ein Editor ungespeicherte Änderungen hat, bleibt die Seite stehen: Ein Dialog bietet an, sich in einem neuen Tab neu anzumelden und danach zu speichern (oder zu verwerfen). Beim Schließen oder Neuladen eines Tabs mit ungespeicherten Änderungen fragt der Browser nach.
- **Links aus Mails** (Passwort vergessen, Einladungen): 32 zufällige Bytes, in der Datenbank nur als SHA-256-Hash; gelten eine Stunde bzw. 7 Tage, nur einmal, und nur der neueste je Person und Art (Zurücksetzen bzw. Einladung). Die Adresse im Link kommt nie aus dem Host-Header der Anfrage. „Passwort vergessen“ verrät weder durch Antwort noch durch Antwortzeit, ob es ein Konto gibt. Die Mail allein öffnet kein geschütztes Konto: Nach dem Zurücksetzen fragt die Anmeldung weiter nach dem Code der Authenticator-App, und Konten mit Passkey bestätigen das Zurücksetzen mit einem davon (siehe [E-Mail](#e-mail)).
- **Anmeldeschutz (freiwillig je Konto):** zweiter Faktor per Authenticator-App (TOTP; jeder Code gilt einmal, falsche Codes zählen wie falsche Passwörter, Wiederherstellungscodes liegen nur als Hash in der Datenbank) und Passkeys (WebAuthn, immer mit Prüfung der Person am Gerät, gebunden an die Adresse des Backends – eine nachgebaute Anmeldeseite unter fremder Adresse bekommt keine gültige Antwort). Einrichten und Entfernen brauchen das aktuelle Passwort. Das Geheimnis der Authenticator-App steht in der Datenbank (und damit in Sicherungen) – die Datei ist nur für den Dienst lesbar.
- **KI-Agenten (MCP):** nur mit Agent-Token; der Agent hat genau die Rechte des Kontos hinter dem Token, alle Prüfungen laufen über dieselben Routen wie in der Oberfläche. Webseiten fremder Adressen werden abgewiesen.
- **CSRF-Schutz:** Zustandsändernde Admin-Requests brauchen den Header `X-Requested-With: elysium`, den fremde Seiten ohne CORS-Freigabe nicht setzen können.
- **Rechte** werden serverseitig bei jedem Request geprüft; Schutz gegen Rechteausweitung (siehe Rollen). Was öffentlich sichtbar wird, entscheidet nur, wer veröffentlichen darf – auch Umwandeln in Ordner oder Verschieben veröffentlichter Seiten in andere Bereiche. Preview-Tokens (zeigen Entwürfe) gibt es nur mit Leserecht auf Seiten.
- **Seitenbereiche** gelten überall: Wer auf Teilbäume beschränkt ist, kann die Startseite nicht wechseln, sieht in der Vorschau-Suche außerhalb nur Veröffentlichtes und kann Rollen nur ändern, wenn er alle Personen mit dieser Rolle auch direkt bearbeiten dürfte. Die Einschränkung lässt sich nicht abstreifen: Rollen ändern oder löschen und Konten verwalten geht nur, solange dadurch niemand – auch man selbst – einen größeren Bereich bekommt als den eigenen. Titel von Seiten außerhalb des Bereichs nennen weder die Qualitätsprüfung noch die Besucherzahlen, solange die Seite nicht öffentlich ist. Der Seitenbaum ist höchstens 60 Ebenen tief.
- **Preview-Token** gelten nur, solange das Konto, das sie angelegt hat, selbst alle Entwürfe sehen dürfte: aktiv, mit dem Recht „Seiten ansehen“ und ohne Beschränkung auf Seitenbereiche. Sonst zeigen seine Token keine Entwürfe mehr (dann einen neuen anlegen).
- **Ausgehende Anfragen** (Webhooks, Benachrichtigungen von Extensions über `ctx.post`) erreichen im Produktivbetrieb keine internen Adressen. Geprüft wird die Adresse, zu der die Verbindung tatsächlich aufgebaut wird (auch IPv6-Schreibweisen mit eingebetteter IPv4-Adresse); Weiterleitungen werden nicht verfolgt. Extensions sollten für im Backend einstellbare Adressen `ctx.post` statt `fetch` verwenden.
- **Bild-Varianten** sind begrenzt: pro Bild 60 Varianten bzw. 48 MB, alle zusammen 2 GB – verdrängt wird, was am längsten niemand abgerufen hat. Pro Bild weichen zuerst die Varianten des Anschlusses (IP-Adresse bzw. IPv6-/64-Netz), der die meisten davon erzeugt hat: Wer mit Unsinnsgrößen flutet, verdrängt seine eigenen, nicht die Größen der Website.
- **Anmeldung:** Fünf falsche Passwörter pausieren nur den Absender (IP-Adresse bzw. IPv6-/64-Netz) für 15 Minuten – das Konto selbst lässt sich so nicht aussperren. Weil ein IPv6-Anschluss meist viele /64-Netze hat, pausieren 20 Fehlversuche aus demselben /48-Netz das ganze /48 (ebenfalls nur für diesen Absender). Erst 50 Fehlversuche in 15 Minuten aus mindestens 10 verschiedenen Netzen (IPv4-Adressen bzw. IPv6-/48-Netzen) sperren das Konto für alle; kommen die 50 aus weniger Netzen, pausieren nur diese Netze für 15 Minuten. Meldet sich jemand aus einem Netz richtig an, zählen dessen Tippfehler nicht mehr mit – das eigene Netz pausiert dann auch nicht mit. Grenze dieser Lösung: Teilen sich viele Kunden eines Anbieters ein /48-Netz, kann jemand aus diesem Netz die Passwort-Anmeldung eines Kontos für alle anderen aus demselben /48 für 15 Minuten pausieren. Anmelden mit Passkey geht dann weiterhin, ebenso von jedem anderen Anschluss; ein Administrator kann die Pause in der Benutzerliste aufheben („Entsperren“). E-Mail-Adresse und Passwort ändert man nur mit dem aktuellen Passwort.
- **Fotos** werden ohne Standort gespeichert: GPS- und Ortsangaben (EXIF und XMP) in JPG, PNG, WebP und AVIF entfernt Elysium CMS beim Hochladen – ohne das Bild neu zu kodieren, Animationen, Ausrichtung und andere Angaben (Kamera, Urheber) bleiben. Nicht bereinigt werden GIF und MP4 (Videos vom Handy können einen Aufnahmeort enthalten). Bilder, die vor 0.6.1 hochgeladen wurden (außer JPEG-EXIF), können noch einen Standort enthalten: `npm run cli -- strip-locations` bereinigt sie nachträglich (Browser und CDN können die alte Fassung noch eine Weile ausliefern; ältere Sicherungen behalten die alten Dateien) – oder die Bilder neu hochladen. Präparierte oder sehr ungewöhnlich aufgebaute Bilder, die sich nicht in vertretbarer Zeit prüfen lassen, werden abgelehnt.
- **Hochkant-Fotos:** Breite und Höhe gelten so, wie das Bild angezeigt wird (EXIF-Ausrichtung bzw. Drehung in AVIF); Zuschnitte folgen dem Fokuspunkt. Bis 0.6.0 gespeicherte Maße werden beim ersten Start einmal richtiggestellt.
- **Extensions:** Einstellungen ändern und Aufgaben von Hand starten darf nur, wer neben „Extensions verwalten“ auch die Rechte hat, die die Extension selbst vergibt. Antworten von Extension-Routen werden nicht zwischengespeichert, solange die Extension das nicht selbst festlegt.
- **Übersetzte Adressen** sind je Sprache eindeutig – geprüft wird so, wie Besucher sie bekommen: Ein Entwurf einer Übersetzung kann nicht verdecken, dass eine Seite die Adresse einer anderen belegt.
- **Anfragen**, deren Inhalt nicht innerhalb von fünf Minuten vollständig ankommt, werden beendet.
- **Weiterleitungen:** Wer auf Seitenbereiche beschränkt ist, sieht und legt nur Weiterleitungen zu Seiten in seinem Bereich an.
- **Import „Ersetzen“** legt vorher automatisch eine Sicherung an.
- **Dateirechte:** Die Datenbank (samt -wal/-shm) ist nur für den Benutzer lesbar, unter dem Elysium CMS läuft (0600).
- **Caching:** Antworten mit Token oder Session sind `private, no-store` mit `Vary: Authorization, Cookie` – nichts Geschütztes landet in einem CDN.
- **Geheime Extension-Einstellungen** (z. B. Webhook-Secret) verlassen den Server nie im Klartext („secret“ gibt es nur für Felder der obersten Ebene). Mit `secretFor: ['via', 'baseUrl']` gehört ein Geheimnis zu anderen Einstellungen: Ändert sich eine davon, wird es nicht weiterverwendet, sondern neu verlangt. Fehlt `secretFor`, gilt das für jede andere Einstellung, sobald jemand ohne volle Rechte speichert. Vergibt eine Extension eigene Rechte, ändert ihre Einstellungen und startet ihre Aufgaben nur, wer diese Rechte hat und auf alle Seiten zugreifen darf. In eigenen Routen filtert `pageAllowed(req, pageId)` nach den Seitenbereichen des Benutzers.
- **Eingaben** werden mit Zod bzw. gegen die Felddefinitionen validiert; unbekannte Felder werden verworfen. Richtext wird gegen eine Whitelist neu aufgebaut, `javascript:`-Links fliegen raus.
- **Dateien sind über ihre Adresse öffentlich:** Was unter `/uploads/…` liegt, ist für jeden abrufbar, der die Adresse kennt – auch wenn die Datei nur auf einer unveröffentlichten Seite steht oder die Auslieferung auf Tokens umgestellt ist. Geschützt sind Dateien allein durch ihren zufälligen, nicht erratbaren Namen. Wirklich Vertrauliches gehört deshalb nicht in die Medien.
- **Einbetten:** Hochgeladene Dateien (z. B. ein PDF unter `/uploads/…`) darf jede Website in `<iframe>`, `<embed>` oder `<object>` einbetten; für das Backend selbst bleibt Einbetten verboten (`frame-ancestors 'none'`).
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
    db/                 Datenbank + Migrationen (mysql/: dieselbe Schnittstelle mit MySQL/MariaDB)
  test/                 API-Tests
admin/
  src/
    views/              Seiten des Backends
    components/         Seitenbaum, Editor, Feld-Eingaben, UI-Bausteine
    styles/             Tailwind-Theme + Design-Tokens
extensions/             webhooks, reading-time, ai-pages
data/                   SQLite + Uploads (nicht im Git)
```

### Design

Eigenes Designsystem auf Tailwind-Basis, definiert in `admin/src/styles/tokens.css` (Farben, Schatten, Dark Mode) und `main.css` (Tailwind-Theme + wenige Bausteine wie `.btn`, `.input`, `.card`):

- Neutrale, ruhige Flächen; die Primärfarbe (`brand`) nur für Aktionen, Auswahl und Fokus
- Schwebende Arbeitsfläche auf hellgrauem Rahmen, großzügige Typografie, ⌘K-Spotlight-Suche
- Schriften: Geist (UI) und Geist Mono (Pfade, Schlüssel) – lokal eingebunden, kein Google-Fonts-Request
- Dark Mode automatisch oder per Schalter im Benutzermenü
- **Primärfarbe wählbar** unter Einstellungen (16 Paletten im Tailwind-Stil, gilt für alle Benutzer, auch im Dark Mode). Der Status „live“ bleibt immer grün.
- **Eigenes Logo & Favicon** unter Einstellungen → Logo & Favicon (Bild aus der Medienverwaltung). Das Logo erscheint in der Navigation und auf der Anmeldeseite, das Favicon im Browser-Tab und in der eingeklappten Navigation. Ohne Auswahl – oder wenn die Datei gelöscht wurde – gilt das Elysium-CMS-Zeichen. SVG ist als Upload gesperrt, also PNG/WebP verwenden.

---

## Stand

| Bereich | Status |
|---------|--------|
| Server-API, Delivery, Rechte, Extensions | ✅ fertig, durch Tests abgedeckt |
| Installations-Wizard, Login | ✅ |
| Installation per `npx` oder Docker-Image (amd64, arm64), Update mit einem Klick | ✅ |
| Seitenbaum (Drag & Drop) & Seiten-Editor (Inhalte, Eigenschaften, SEO) | ✅ |
| Admin-Ansichten: Übersicht, Inhaltstypen-Baukasten, Medien, Benutzer, Rollen, API-Zugriff, Extensions, Verlauf, Einstellungen, Konto | ✅ |
| Vorlagen & globale Blöcke, mehrere Seiten gemeinsam und zum Termin veröffentlichen, Qualitätssicherung, Live-Updates, Website-Import | ✅ |
| ⌘K-Spotlight-Suche, Inhaltsvorschau der Elemente, mehrere Frontends | ✅ |
| Mehrsprachigkeit, Live-Vorschau, verschachtelte Elemente, Weiterleitungen, Sitemap/robots, Bild-Varianten, Seiten planen, Seitenrechte, Export/Import, Typ-Gruppen | ✅ |
| Arbeitsstand vs. Live, Versionen & Wiederherstellen, Konflikterkennung, Datensätze mit Verweis-Feld | ✅ |
| Statistiken ohne Cookies (Besucher, Aufrufe, meistbesuchte Seiten, Herkunft) | ✅ |
| KI: Seiten anlegen, füllen und übersetzen (Claude, Codex, OpenAI, Gemini, andere), Oberfläche in acht Sprachen, Elemente je Sprache | ✅ |
| E-Mail per SMTP: „Passwort vergessen“, Einladungen, Link zum Zurücksetzen vom Admin | ✅ |
| Website-Vorlagen für Nuxt, Next.js, React, Vue und Angular; Gerüst je Inhaltstyp für das gewählte Framework | ✅ |

Noch nicht drin (gute nächste Schritte): mehrsprachige Datensätze, Freigabe-Workflow, mehrere Sites pro Installation.

## Lizenz

Elysium CMS steht unter der [MIT-Lizenz](../LICENSE): benutzen, ändern und weitergeben ist erlaubt, solange der Lizenztext erhalten bleibt. Eine Gewähr gibt es nicht.
