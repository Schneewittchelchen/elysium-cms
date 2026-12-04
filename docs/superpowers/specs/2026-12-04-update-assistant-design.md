# Update-Assistent – Design

Stand: 2026-12-04 · Status: Entwurf, Fragen des Prüfers eingearbeitet

## Worum es geht und warum

Elysium CMS soll von Leuten ohne IT-Wissen betrieben werden können. Heute erfährt niemand von neuen Versionen, und ein Update hieße: Dateien von Hand austauschen, `npm install`, `npm run build`, neu starten – und hoffen, dass Datenbank-Umbauten und eigene Extensions mitspielen.

Gewünscht (Nico):

- Das System **erkennt selbst**, dass es eine neue Version gibt.
- In der Seitenleiste bekommt **„Einstellungen“ einen Punkt in der Primärfarbe**, auf der **Übersicht erscheint ein kleiner Hinweis**.
- Unter **Einstellungen → Update** führt ein **Assistent** das Update durch – **mit einem Klick im Browser** (Ansatz A, von Nico gewählt).
- Der Assistent **sorgt dafür, dass Breaking Changes nichts kaputt machen**: Inhalte, Einstellungen und eigene Extensions überstehen das Update, und wenn etwas schiefgeht, ist der alte Stand automatisch zurück.

## Ziele

1. Neue Versionen werden automatisch erkannt (täglich und beim Öffnen des Update-Tabs).
2. Hinweis an zwei Stellen: Punkt an „Einstellungen“ in der Seitenleiste, kleiner Hinweis auf der Übersicht (wegklickbar je Version).
3. Ein Update lässt sich im Browser starten und läuft ohne Terminal durch – Herunterladen, Bauen, Prüfen, Umschalten, Neustart.
4. Vor dem Umschalten wird die neue Version **an einer Kopie der echten Daten geprüft** (Datenbank-Umbau, Start, eigene Extensions). Schlägt das fehl, bleibt alles, wie es ist.
5. Schlägt etwas **nach** dem Umschalten fehl (Server kommt nicht hoch), wird automatisch auf den alten Stand samt Datenbank zurückgestellt.
6. Vor dem Update zeigt der Assistent, was sich ändert (Release-Notes), und hebt Breaking Changes hervor.
7. Ein manuelles „Zurück zur vorherigen Version“ ist möglich, solange die vorherige Version aufbewahrt ist.

## Nicht-Ziele

- Kein Update-Mechanismus für **Docker**-Installationen und andere schreibgeschützte Umgebungen – dort zeigt der Tab nur „Neue Version verfügbar“ mit Anleitung.
- Kein Update für **Entwicklungs-Checkouts** (Ordner mit `.git`): dort Hinweis „mit `git pull` aktualisieren“.
- Keine automatischen Updates ohne Klick (auch nicht nachts).
- Keine Updates von Extensions Dritter (nur Elysium CMS selbst und die mitgelieferten Extensions).
- Kein Downgrade auf beliebige ältere Versionen – nur zurück zur unmittelbar vorherigen.

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- Ein Update überschreibt `data/`, `.env`, eigene Extensions oder vom Nutzer geänderte Konfiguration.
- Die Website ist nach einem fehlgeschlagenen Update offline und braucht das Terminal zur Rettung.
- Die Oberfläche spricht Entwicklersprache („npm ERR!“, „exit code 1“) statt verständlich zu sagen, was los ist und was jetzt passiert.
- Ein halbes Update: Dateien neu, Datenbank alt (oder umgekehrt).

## Rahmenbedingungen (aus dem Code)

- **Installation ist eine Kopie ohne Git.** Der Installer (`packages/create-elysium-cms`) kopiert die Git-verwalteten Dateien des Repos ohne `.git`, `data`, `.env`, `node_modules`, `dist`, `packages` und schreibt eine `.gitignore`.
- **Version:** steht in `package.json` (aktuell `0.5.0`). `API_VERSION` in `server/src/routes/system.ts` ist fest `0.1.0` und wird von `/api/meta` ausgeliefert – soll künftig aus `package.json` kommen.
- **Quelle neuer Versionen:** GitHub-Releases von `Schneewittchelchen/elysium-cms`. Pre-Releases zählen, solange die installierte Version selbst ein Pre-Release ist oder < 1.0.
- **Datenbank:** Migrationen laufen beim Start (`server/src/db/migrations.ts`) und legen vor jedem Umbau eine Sicherung an (`backupBefore`). Sicherungen und Wiederherstellung gibt es (`server/src/core/backups.ts`, CLI `backup`/`restore`).
- **Start heute:** `npm start` → `NODE_ENV=production tsx src/index.ts` im Workspace `server`. Der Installer startet am Ende `npm start` im Vordergrund. Andere betreiben es mit systemd/pm2.
- **Eigene Extensions** liegen in `extensions/` neben den mitgelieferten (`forms`, `webhooks`, `reading-time`, `ai-pages`). Sie haben keine deklarierte API-Version.
- **Einstellungs-Reiter** kommen aus `admin/src/lib/sections.ts` (`SECTIONS.settings`), Rechte über `settings.manage`.
- **Live-Dev-Server** des Entwicklers laufen aus demselben Arbeitsbaum – beim Bauen darauf achten, dass jeder Zwischenstand lädt.

## Ansätze

| | Ansatz | Abwägung |
|---|---|---|
| **A** | **Ein Klick im Browser** – Assistent lädt, baut, prüft an einer Kopie, tauscht, startet über einen Wächter neu, stellt bei Fehlern automatisch zurück | Für Redakteure machbar; braucht einen Wächter-Prozess für den Neustart und sorgfältige Rückfall-Logik |
| B | Browser meldet, Update per Befehl `npm run cli -- update` | Einfacher und robuster, aber für Nicht-ITler nicht machbar |
| C | Nur Hinweis mit Anleitung | Kaum Aufwand, löst das eigentliche Problem nicht |

**Gewählt: A** (Nico). B entsteht als Nebenprodukt mit: Die eigentliche Update-Logik ist ein Kern-Modul, das sowohl der Assistent als auch ein CLI-Befehl aufrufen.

## Entwurf

### 0. Versionen und Release-Paket (entschieden: Nico)

- **`package.json` ist maßgeblich** und trägt die Version exakt so wie der Tag, inklusive Zusatz: `0.6.0-beta` ↔ Tag `v0.6.0-beta`. Vergleich streng nach SemVer.
- **GitHub Action** (`.github/workflows/release.yml`), ausgelöst durch einen Tag `v*`:
  - prüft, dass Tag und `package.json` übereinstimmen (sonst Abbruch),
  - baut das Release-Paket `elysium-cms-<version>.tar.gz` mit derselben Bereinigung wie der Installer, inklusive fertig gebautem `admin/dist`,
  - legt eine `manifest.json` bei (Version, Liste aller Dateien mit SHA-256) und eine `elysium-cms-<version>.tar.gz.sha256`,
  - hängt alles an das Release (als Entwurf, falls Nico es noch nicht veröffentlicht hat; Notizen schreibt Nico).
- **Prüfung beim Update:** SHA-256 des Pakets gegen die `.sha256`-Datei, danach jede Datei gegen das Manifest. Ohne gültiges Paket kein Update.
- **Installer** installiert künftig das neueste Release-Paket statt des Stands von `main` und legt dessen `manifest.json` in die Installation (`.elysium/manifest.json`). Das ist die Grundlage für „welche Dateien gehören zu dieser Version“ und „hat jemand Kerndateien geändert“.
- Installationen ohne Manifest (alte Installationen von `main`): Das erste Update behandelt alle Dateien, die im neuen Manifest stehen, als Programmdateien; geänderte Kerndateien lassen sich dann nicht erkennen – der Assistent sagt das einmalig dazu.

### 1. Wächter (Neustart)

- Neuer Einstiegspunkt `server/src/launcher.ts` (reines Node, keine Abhängigkeiten aus `node_modules`, damit er beim Tauschen nichts sperrt): startet den eigentlichen Server als Kindprozess und startet ihn neu, wenn er mit dem **Neustart-Code** (z. B. 75) endet. Jeder andere Exit-Code beendet auch den Wächter (Verhalten wie heute).
- **Der Wächter tauscht die Dateien**, nicht der laufende Server – und zwar erst, nachdem der Server beendet ist. So ist keine Datei gesperrt; das funktioniert auch unter **Windows** (Entscheidung Claude). Statt Verknüpfungen (`.env`) wird kopiert.
- `npm start` läuft künftig über den Wächter. systemd/pm2-Setups, die `npm start` verwenden, profitieren automatisch.
- Läuft der Server **nicht** unter dem Wächter (Umgebungsvariable, die der Wächter setzt), gibt es **kein Ein-Klick-Update**: Der Reiter erklärt, wie man den Start auf `npm start` umstellt (systemd/pm2-Beispiel). Ohne Wächter könnte niemand automatisch zurückstellen (Entscheidung Claude).
- Der Wächter übernimmt auch den **automatischen Rückfall** (siehe 4), weil nur er sieht, ob die neue Version hochkommt.

### 2. Erkennen

- Kern-Modul `server/src/core/updates.ts`: fragt `https://api.github.com/repos/Schneewittchelchen/elysium-cms/releases` ab (ohne Token, mit kurzem Timeout), höchstens einmal täglich plus auf Knopfdruck. Ergebnis wird in den Einstellungen zwischengespeichert.
- Vergleich per SemVer mit der installierten Version aus `package.json`.
- Abschaltbar mit `ELYSIUM_UPDATE_CHECK=false` (für abgeschottete Server) – dann keine Anfrage nach außen.
- Die Anfrage enthält keine Daten der Installation (keine Website-Adresse, keine Kennung).

### 3. Hinweis in der Oberfläche

- `GET /api/admin/update` liefert: installierte Version, neueste Version, ob ein Update möglich ist (und wenn nicht: warum – Docker/Git/kein Schreibrecht), Release-Notes der übersprungenen Versionen, laufender Update-Status.
- Seitenleiste: kleiner Punkt in `--brand` an „Einstellungen“, sichtbar für alle mit `settings.manage`, solange eine neuere Version existiert.
- Übersicht: schmaler Hinweis über den Kästen („Version 0.6.0 ist da – Was ist neu? · Jetzt aktualisieren“), wegklickbar je Version (pro Benutzer gespeichert). Nur für `settings.manage`.
- Neuer Reiter **Einstellungen → Update** (`/settings/update`), Teil von `SECTIONS.settings`.

### 4. Ablauf des Updates

Der Assistent zeigt die Schritte mit Fortschritt; jeder Schritt hat einen verständlichen Text.

1. **Vorprüfen:** Wächter vorhanden, Schreibrechte im Projektordner, genug freier Speicher (Daumenregel: 3× Projektgröße ohne `data/`), kein laufendes Update, Node-Version passt zu `engines` der neuen Version, geänderte Kerndateien (Vergleich mit `.elysium/manifest.json`) → Warnung mit Liste.
2. **Release-Notes zeigen**, Breaking Changes hervorgehoben (Abschnitt `### Breaking changes`). Bei Breaking Changes zusätzlich ein Haken „Ich habe die Änderungen gelesen“.
3. **Herunterladen und prüfen:** Release-Paket nach `data/updates/<version>/`, Prüfsumme und Manifest prüfen.
4. **Vorbereiten im Nebenordner:** eigene Extensions aus dem laufenden Projekt hineinkopieren, `.env` kopieren, `npm ci --omit=dev` bzw. `npm install` (Admin ist schon gebaut). Die Website läuft dabei normal weiter.
5. **Probelauf an einer Kopie:** frische Kopie der Datenbank in einen Probeordner, neue Version dort auf einem freien Port starten – **ohne Seiteneffekte** (keine geplanten Aufgaben, keine Webhooks, keine Mails). Migrationen laufen gegen die Kopie; Gesundheitsprüfung (`/api/meta`, eine Seite der Delivery-API, alle Extensions geladen). Schlägt etwas fehl: Abbruch mit Grund („Die Extension ‚newsletter‘ startet mit der neuen Version nicht: …“); am laufenden System hat sich nichts geändert.
6. **Sicherung und Sperre (ab hier nur Sekunden):** Speichern wird gesperrt – im Backend mit Hinweis „Elysium CMS wird aktualisiert – gleich wieder da“, bei schreibenden Anfragen der Website (z. B. Formulare) mit 503 „bitte gleich noch einmal“. Dann vollständige Sicherung über `ctx.backups` (Kennzeichnung „vor Update auf x.y.z“, von der automatischen Aufräumung ausgenommen).
7. **Übergabe an den Wächter:** Der Server schreibt eine Übergabe-Datei (welche Version, welcher Nebenordner, welche Sicherung) und beendet sich mit dem Neustart-Code.
8. **Tauschen (Wächter):** Programmdateien der laufenden Version – **nur die laut Manifest** – nach `data/updates/previous/` verschieben, vorbereitete Version an ihren Platz. Alles andere im Projektordner bleibt liegen (eigene Skripte, pm2-Datei, Frontend-Ordner …). Geänderte Kerndateien landen mit in `previous/`.
9. **Starten und bestätigen:** Der Wächter startet die neue Version (Migrationen gegen die echte Datenbank, mit eigener Sicherung) und wartet, bis sie gesund ist (Zeitlimit z. B. 60 s). Erst dann gilt das Update als erfolgreich; die Sperre endet mit dem Start.
10. **Automatischer Rückfall**, wenn Schritt 9 scheitert: Programmdateien aus `previous/` zurück, Datenbank aus der Sicherung aus Schritt 6 zurück, alte Version starten. Die Oberfläche zeigt danach: „Das Update auf x.y.z hat nicht geklappt, Elysium CMS läuft wieder mit der vorherigen Version. Grund: …“

- **Was nie angefasst wird:** `data/`, `.env`, eigene Extensions (alles in `extensions/`, was nicht zu den mitgelieferten gehört), `node_modules` wird im Nebenordner neu aufgebaut.
- **Mitgelieferte Extensions** werden mit aktualisiert. Hat jemand eine mitgelieferte Extension oder eine andere Kerndatei verändert, erkennt das der Abgleich mit `.elysium/manifest.json`; der Assistent warnt vorher, die geänderte Fassung wird überschrieben und in `data/updates/previous/` aufbewahrt (Entscheidung Claude).
- **Inhalte, die während des Updates gespeichert werden:** Gesperrt ist nur zwischen Sicherung (Schritt 6) und erfolgreichem Start (Schritt 9) – wenige Sekunden. Davor wird normal gearbeitet; der Probelauf nutzt eine frische Kopie (Entscheidung Claude).

### 5. Zurück zur vorherigen Version

- Im Update-Reiter: „Zurück zu 0.5.0“, solange `previous/` und die passende Sicherung existieren. Warnt, dass Inhalte seit dem Update verloren gehen, wenn die Datenbank zurückgestellt werden muss (nur nötig, wenn das Update Migrationen hatte).

### 6. Rechte & Protokoll

- Nur mit `settings.manage`. Jedes Update, jeder Rückfall steht im Aktivitätsprotokoll.

### 7. CLI

- `npm run cli -- update` (prüfen und aktualisieren, gleiche Schritte, Fortschritt im Terminal) und `npm run cli -- update --rollback`.

## Vom Prüfer gefragt, vom Builder zu entscheiden

- Datenordner oder Extension-Ordner außerhalb des Projekts (`ELYSIUM_DATA_DIR`, `ELYSIUM_EXTENSIONS_DIR`): werden nie verschoben; Pfade aus der Konfiguration übernehmen.
- CLI-Update bei laufendem Server: über die Admin-API des laufenden Servers anstoßen oder ablehnen.

## Was dem Builder überlassen bleibt

- Genaues Format des Fortschritts (Polling vs. Server-Sent Events – SSE gibt es bereits für Live-Updates).
- Wie der Wächter die Gesundheit prüft (HTTP-Abfrage vs. Nachricht vom Kindprozess).
- Aufbau des Probelaufs im Detail (Ports, Zeitlimits).
- Texte und Gestaltung – im Stil der bestehenden Einstellungs-Reiter, deutsch, verständlich für Nicht-ITler, mit Übersetzungen für alle acht Sprachen.
- Tests: Kern-Modul mit gefälschten Releases und einem lokalen Archiv; Rückfall-Pfad ausdrücklich testen.
