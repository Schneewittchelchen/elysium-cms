# Update-Assistent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Elysium CMS erkennt neue Versionen, zeigt das in der Oberfläche an und spielt sie mit einem Klick im Browser ein – geprüft an einer Kopie der Daten, mit automatischem Rückfall.

**Architecture:** Ein GitHub-Workflow baut zu jedem Tag ein geprüftes Release-Paket (Tarball + `manifest.json` + SHA-256). Im Server prüft `UpdateService` die Releases, `UpdateRunner` lädt, baut und testet die neue Version in einem Nebenordner und übergibt per Datei an einen abhängigkeitsfreien Wächter (`server/launcher.mjs`), der nach dem Ende des Servers die Dateien tauscht, neu startet, die Gesundheit prüft und bei Fehlern zurückstellt.

**Tech Stack:** Node 22 (nur Bordmittel in Wächter und Release-Skript; `tar` des Systems), Fastify 5, better-sqlite3, zod 4, Vue 3 + Tailwind 4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-update-assistant-design.md`

## Global Constraints

- Release-Quelle: `https://api.github.com/repos/Schneewittchelchen/elysium-cms/releases`; keine Daten der Installation in der Anfrage.
- `package.json` (Root) ist maßgeblich; Tag = `v` + Version, inklusive Zusatz (`0.6.0-beta` ↔ `v0.6.0-beta`). Vergleich streng nach SemVer.
- Pre-Releases zählen, solange die installierte Version ein Pre-Release oder < 1.0 ist.
- Release-Assets: `elysium-cms-<version>.tar.gz`, `elysium-cms-<version>.tar.gz.sha256`, `manifest.json`.
- Abschaltbar: `ELYSIUM_UPDATE_CHECK=false` → keine Anfrage nach außen.
- Neustart-Code des Servers: `75`. Gesundheits-Zeitlimit: `60` s.
- Nie anfassen: `data/` (bzw. `ELYSIUM_DATA_DIR`), `.env`, eigene Extensions, Dateien, die nicht im Manifest stehen.
- Kein Ein-Klick-Update bei: Docker (`/.dockerenv`), Git-Checkout (`.git` im Projektordner), ohne Wächter (`ELYSIUM_LAUNCHER` ≠ `1`), ohne Schreibrecht.
- Rechte: nur `settings.manage`. Jedes Update und jeder Rückfall ins Aktivitätsprotokoll.
- Oberfläche: deutsche Texte im Quellcode, für Nicht-ITler verständlich, keine Entwicklersprache in Meldungen; Übersetzungen für en, fr, es, it, nl, zh, ja (`admin/src/locales/<code>.json`, Server-Texte in `<code>.server.json`); `npm run i18n -- --missing` muss 0 fehlend / 0 überzählig melden.
- Live-Dev-Server laufen aus diesem Arbeitsbaum: jede Datei so ändern, dass jeder Zwischenstand lädt.
- Commit-Nachrichten auf Englisch, mit `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- Der Server kommt nach dem Tauschen gar nicht hoch (Syntaxfehler, fehlendes Modul) → Wächter stellt zurück, ohne dass der Server selbst mithelfen kann.
- Download bricht mittendrin ab oder Prüfsumme stimmt nicht → Abbruch, am laufenden System hat sich nichts geändert, Nebenordner wird aufgeräumt.
- Eine eigene Extension wirft in `setup()` mit der neuen Version → Probelauf scheitert mit Name der Extension in der Meldung.
- Jemand speichert im Backend oder sendet ein Formular, während getauscht wird → 503 mit verständlichem Text, nach dem Start geht es wieder; kein Datenverlust bei Rückfall.
- Zwei Admins klicken gleichzeitig auf „Aktualisieren“ → nur ein Update läuft, der zweite bekommt „läuft schon“.

---

## File Structure

| Datei | Aufgabe |
|---|---|
| `server/src/lib/version.ts` | installierte Version, SemVer-Vergleich |
| `scripts/release-files.mjs` | gemeinsame Liste „was gehört ins Paket“ + Bereinigung von `package.json` (Installer, Release-Skript) |
| `scripts/build-release.mjs` | baut Tarball, Manifest, Prüfsumme |
| `.github/workflows/release.yml` | Release-Paket zu jedem Tag `v*` |
| `server/src/core/updates.ts` | `UpdateService`: Releases abfragen, Status, Gründe gegen Ein-Klick |
| `server/src/core/update-runner.ts` | `UpdateRunner`: herunterladen, prüfen, vorbereiten, Probelauf, Sperre, Übergabe |
| `server/src/core/update-files.ts` | Manifest lesen, geänderte Kerndateien, Prüfsummen, Entpacken (geteilt mit Wächter-Tests) |
| `server/launcher.mjs` | Wächter: startet Server, tauscht, prüft, stellt zurück (keine Abhängigkeiten) |
| `server/src/routes/updates.ts` | `/api/admin/update*` |
| `admin/src/views/UpdateView.vue` | Reiter Einstellungen → Update |
| `admin/src/lib/update.ts` | Update-Status für Seitenleiste und Übersicht |

---

### Task 1: Version und SemVer

**Files:**
- Create: `server/src/lib/version.ts`
- Modify: `server/src/routes/system.ts:23,53` (`API_VERSION` → `APP_VERSION`)
- Test: `server/test/version.test.ts`

**Interfaces:**
- Produces: `APP_VERSION: string` (aus Root-`package.json`, einmal gelesen), `compareVersions(a: string, b: string): -1 | 0 | 1`, `isPrerelease(v: string): boolean`, `parseTag(tag: string): string | null` (`v0.6.0-beta` → `0.6.0-beta`, Unsinn → `null`).

- [ ] **Step 1: Write the failing test** `server/test/version.test.ts`:
  - `compareVersions('0.5.0-beta', '0.5.0') === -1`, `compareVersions('0.6.0-beta', '0.5.0') === 1`, `compareVersions('0.6.0-beta.2', '0.6.0-beta.10') === -1`, `compareVersions('1.0.0', '1.0.0') === 0`
  - `isPrerelease('0.6.0-beta') === true`, `isPrerelease('1.0.0') === false`
  - `parseTag('v0.6.0-beta') === '0.6.0-beta'`, `parseTag('latest') === null`
  - `APP_VERSION` gleich `JSON.parse(readFileSync(ROOT_DIR/package.json)).version`
  - `GET /api/meta` → `version === APP_VERSION`
- [ ] **Step 2:** `npm test -- version` → FAIL (Modul fehlt)
- [ ] **Step 3:** `version.ts` implementieren (SemVer 2.0 Vorrang-Regeln inkl. numerischer Pre-Release-Teile, ohne Abhängigkeit); `/api/meta` liefert `APP_VERSION`; `API_VERSION` entfernen und Verwendungen umstellen.
- [ ] **Step 4:** `npm test -- version` → PASS; `npm run typecheck` grün
- [ ] **Step 5:** Commit `Version: read from package.json, SemVer comparison`

### Task 2: Release-Paket und Workflow

**Files:**
- Create: `scripts/release-files.mjs`, `scripts/build-release.mjs`, `.github/workflows/release.yml`
- Modify: `packages/create-elysium-cms/scripts/prepare-template.mjs` (nutzt `release-files.mjs` statt eigener `SKIP`-Liste)
- Test: `server/test/release-package.test.ts`

**Interfaces:**
- Produces (`scripts/release-files.mjs`):
  - `releaseFiles(repoDir: string): string[]` – `git ls-files` minus Ausschlüsse (dieselben Regeln wie heute in `prepare-template.mjs`: `.env*`, SQLite, Archive, Logs, `packages/`, IDE-Ordner …), relative POSIX-Pfade, sortiert.
  - `cleanPackageJson(pkg: object): object` – entfernt `bin`, `repository`, `homepage`, `bugs`, `@clack/prompts`, Skript `pack:installer`; setzt `private: true`; **lässt `name` unverändert**.
- Produces (`scripts/build-release.mjs`, CLI `node scripts/build-release.mjs <outDir>`): schreibt `<outDir>/elysium-cms-<version>.tar.gz` (Wurzelordner im Archiv: `elysium-cms-<version>/`), `<outDir>/manifest.json`, `<outDir>/elysium-cms-<version>.tar.gz.sha256` (Format: `<hex>  <dateiname>`).
- Manifest-Format (von allen späteren Tasks genutzt):
  ```json
  { "version": "0.6.0-beta", "createdAt": "<ISO>", "files": { "server/src/index.ts": "<sha256>", "...": "..." } }
  ```
  `files` enthält jede Datei im Archiv inklusive `admin/dist/**`, die bereinigte `package.json` und `.elysium/manifest.json` selbst nicht.

- [ ] **Step 1: Write the failing test** `release-package.test.ts` (Timeout 120 s; nutzt das echte Repo):
  - `releaseFiles(ROOT_DIR)` enthält `server/src/index.ts`, enthält keinen Pfad, der mit `data/`, `packages/` oder `.env` beginnt oder auf `.sqlite` endet
  - `cleanPackageJson({ name: 'x', bin: {}, repository: {}, dependencies: { '@clack/prompts': '1' }, scripts: { 'pack:installer': 'x', dev: 'y' } })` → `{ name: 'x', private: true, scripts: { dev: 'y' } }` (ohne `dependencies`)
  - `build-release.mjs` in ein Temp-Verzeichnis mit `ELYSIUM_SKIP_ADMIN_BUILD=1` (Test baut den Admin nicht): Tarball existiert, `.sha256` passt zu `crypto.createHash('sha256')` des Tarballs, `manifest.version === APP_VERSION`, jeder Manifest-Hash passt zur entpackten Datei
- [ ] **Step 2:** Test laufen lassen → FAIL
- [ ] **Step 3:** Implementieren. `build-release.mjs`: Dateien in Staging-Ordner kopieren, `package.json` bereinigen, `npm ci && npm run build` im Staging (außer `ELYSIUM_SKIP_ADMIN_BUILD=1`), `admin/dist` mitnehmen, `node_modules` verwerfen, Manifest schreiben, `tar -czf` aufrufen, Prüfsumme schreiben.
- [ ] **Step 4:** `release.yml`: Auslöser `push: tags: ['v*']`; `permissions: contents: write`; Node 22; prüft `v$(node -p "require('./package.json').version") == $GITHUB_REF_NAME` (sonst Fehler mit klarer Meldung); `node scripts/build-release.mjs out`; `gh release upload "$GITHUB_REF_NAME" out/* --clobber`, und falls das Release fehlt `gh release create "$GITHUB_REF_NAME" out/* --draft --prerelease=<true bei Zusatz> --title "$GITHUB_REF_NAME"`.
- [ ] **Step 5:** Test → PASS; `prepare-template.mjs` nutzt `releaseFiles`; `npm run pack:installer` läuft weiterhin
- [ ] **Step 6:** Commit `Release package: tarball with manifest and checksum, built by a workflow on tags`

### Task 3: Dateien prüfen und entpacken

**Files:**
- Create: `server/src/core/update-files.ts`
- Test: `server/test/update-files.test.ts`

**Interfaces:**
- Produces:
  - `type Manifest = { version: string; createdAt: string; files: Record<string, string> }`
  - `readManifest(file: string): Manifest | null`
  - `sha256File(file: string): Promise<string>`
  - `verifyArchive(tarball: string, sha256Line: string): Promise<void>` – wirft `UpdateError('checksum')`
  - `extractArchive(tarball: string, intoDir: string): Promise<string>` – `tar -xzf` (System-`tar`, auch Windows 10+), gibt den Wurzelordner zurück; lehnt Einträge mit `..` oder absoluten Pfaden ab (vorher `tar -tzf` lesen)
  - `verifyTree(dir: string, manifest: Manifest): Promise<void>` – jede Manifest-Datei vorhanden und Hash gleich, sonst `UpdateError('checksum')`
  - `changedCoreFiles(projectDir: string, manifest: Manifest | null): Promise<string[]>` – Dateien aus dem Manifest, deren Hash im Projekt abweicht; `package.json` wird ohne Feld `name` verglichen, `package-lock.json` nie gemeldet; ohne Manifest → `[]`
  - `class UpdateError extends Error { code: 'checksum' | 'download' | 'space' | 'node' | 'install' | 'trial' | 'busy' | 'not-allowed'; detail?: string }`

- [ ] **Step 1: Write the failing test** mit einem Temp-Projekt (drei Dateien, Manifest von Hand gehasht):
  - `changedCoreFiles` meldet eine geänderte Datei, nicht eine nur im `name` geänderte `package.json`, nicht `package-lock.json`
  - `verifyArchive` wirft `code === 'checksum'` bei falscher Zeile
  - `extractArchive` eines mit `tar` erzeugten Archivs liefert den Wurzelordner; ein Archiv mit Eintrag `../evil` → wirft, nichts außerhalb von `intoDir` angelegt
  - `verifyTree` wirft bei einer fehlenden Datei
- [ ] **Step 2:** FAIL prüfen
- [ ] **Step 3:** Implementieren
- [ ] **Step 4:** PASS
- [ ] **Step 5:** Commit `Update: verify checksums, extract safely, detect changed core files`

### Task 4: Updates erkennen (`UpdateService`) und API

**Files:**
- Create: `server/src/core/updates.ts`, `server/src/routes/updates.ts`
- Modify: `server/src/core/context.ts` (Dienst `updates` anlegen), `server/src/app.ts` (Route registrieren, `ctx.updates.start()` neben `ctx.backups.start()`), `server/src/config.ts` (`updateCheck: boolean` aus `ELYSIUM_UPDATE_CHECK`, `projectDir: string` = `ROOT_DIR`)
- Test: `server/test/updates.test.ts`

**Interfaces:**
- Consumes: `APP_VERSION`, `compareVersions`, `isPrerelease`, `parseTag` (Task 1); `readManifest`, `changedCoreFiles` (Task 3)
- Produces:
  - `type ReleaseInfo = { version: string; tag: string; name: string; notes: string; breaking: boolean; publishedAt: string; prerelease: boolean; assets: { tarball: string; sha256: string; manifest: string } | null }`
  - `type Blocker = 'docker' | 'git' | 'no-launcher' | 'readonly' | 'check-disabled'`
  - `type UpdateStatus = { installed: string; latest: ReleaseInfo | null; newer: ReleaseInfo[]; checkedAt: string | null; blockers: Blocker[]; changedFiles: string[]; progress: UpdateProgress | null; lastResult: { ok: boolean; version: string; message: string; at: string } | null; previous: string | null }`
  - `class UpdateService { constructor(deps: { settings; log; config; fetchReleases?: () => Promise<unknown[]> }); check(force?: boolean): Promise<void>; status(): Promise<UpdateStatus>; start(): void; close(): void }`
  - `breaking` = Notizen enthalten eine Überschrift `### Breaking changes` (Groß/Klein egal) mit mindestens einer Zeile darunter.
  - Cache in Settings unter `updates.cache`; `check(false)` fragt höchstens alle 24 h; Zeitgeber wie `backups.start()` (erste Prüfung nach 2 min, dann stündlich nachsehen, `unref`).
  - Releases ohne die drei Assets werden ignoriert. `draft: true` immer ignoriert.
  - `ELYSIUM_UPDATE_FEED=<pfad.json>` (nur wenn nicht `production`): Releases aus dieser Datei statt von GitHub – für Sichtprüfung und Installer-Tests (Task 8, 9).
  - `UpdateProgress` ist in Task 6 definiert; bis dahin liefert `status()` `progress: null`.
  - Routen (alle `guard('settings.manage')`): `GET /api/admin/update` → `UpdateStatus`; `POST /api/admin/update/check` → `check(true)` dann `UpdateStatus`. Zusätzlich `GET /api/admin/update/badge` mit `guard()` → `{ available: boolean; version: string | null }` (nur `true` für Benutzer mit `settings.manage`), für Seitenleiste und Übersicht.

- [ ] **Step 1: Write the failing test** (`createTestApp` mit `fetchReleases`-Attrappe über `BuildOptions`):
  - installiert `0.5.0`, Releases `v0.5.0`, `v0.6.0-beta`, `v0.7.0` (Draft) → `latest.version === '0.6.0-beta'`, `newer.length === 1`
  - installiert `1.2.0`, Release `v1.3.0-beta` → `latest === null` (Pre-Release ab 1.0 ignoriert, installiert ist kein Pre-Release)
  - Release ohne Assets → ignoriert
  - Notizen mit `### Breaking changes\n- Foo` → `breaking === true`
  - `ELYSIUM_UPDATE_CHECK=false` → `fetchReleases` nie aufgerufen, `blockers` enthält `'check-disabled'`
  - Test-App ohne `ELYSIUM_LAUNCHER=1` → `blockers` enthält `'no-launcher'`; Projektordner mit `.git` → `'git'`
  - Redakteur ohne `settings.manage`: `GET /api/admin/update` → 403, `badge` → `{ available: false }`
  - Netzfehler in `fetchReleases` → `check` wirft nicht, `checkedAt` bleibt, Log-Eintrag
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** Implementieren (`fetchReleases` Standard: `fetch` mit `AbortSignal.timeout(8000)`, Header `accept: application/vnd.github+json`, `user-agent: elysium-cms`)
- [ ] **Step 4:** PASS, `npm test` komplett grün
- [ ] **Step 5:** Commit `Updates: detect new releases from GitHub, status API`

### Task 5: Wächter

**Files:**
- Create: `server/launcher.mjs`
- Modify: Root-`package.json` `"start": "node server/launcher.mjs"` (Server-Workspace-`start` bleibt), `README.md` (Abschnitt „Running in production“: `npm start` startet über den Wächter; systemd-Beispiel mit `npm start`)
- Test: `server/test/launcher.test.ts`

**Interfaces:**
- Produces (exportiert für Tests, Datei ist zugleich ausführbar):
  - Übergabe-Datei `data/updates/handover.json` (Pfad über `ELYSIUM_DATA_DIR` oder `<root>/data`):
    ```json
    { "mode": "update" | "rollback", "version": "0.6.0", "staged": "<abs. Pfad>", "backup": "<Sicherungsname>", "files": ["<rel. Pfad>", "..."], "previousVersion": "0.5.0" }
    ```
    `files` = Programmdateien der laufenden Version (aus deren Manifest bzw. bei fehlendem Manifest aus dem neuen).
  - `swap(root: string, handover: Handover): void` – verschiebt `files` von `root` nach `data/updates/previous/` (Struktur erhalten, vorher leeren), dann alle Dateien aus `staged` nach `root` (überschreibt; `node_modules` als Ganzes ersetzen), schreibt `previous/.version`.
  - `restorePrevious(root: string): void` – Gegenstück für Rückfall.
  - `waitHealthy(url: string, timeoutMs: number): Promise<boolean>` – fragt `GET <url>/api/meta` bis 200.
  - `run()` – Hauptschleife: Kind = `process.execPath ['--import', 'tsx', 'src/index.ts']`, `cwd: <root>/server`, Umgebung + `NODE_ENV=production`, `ELYSIUM_LAUNCHER=1`; Signale an das Kind weiterreichen; Exit-Code ≠ 75 → Wächter endet mit demselben Code; Exit-Code 75 → `handover.json` lesen, `swap` bzw. `restorePrevious`, Kind starten, `waitHealthy(…, 60_000)`; Erfolg → `data/updates/result.json` `{ ok: true, version, at }`, Übergabe löschen; Misserfolg → Kind beenden, `restorePrevious`, Datenbank über `npm run cli -- restore <backup>` der **alten** Version zurück, alte Version starten, `result.json` `{ ok: false, version, message, at }`.
  - Port für `waitHealthy`: `PORT`/`HOST` aus Umgebung bzw. `.env` (gleiche Regeln wie `server/src/config.ts`).
- Keine `import`s außer `node:`-Modulen.

- [ ] **Step 1: Write the failing test** mit Temp-Projekten:
  - `swap` + `restorePrevious` ergeben wieder exakt den Ausgangsbaum (Hashes vergleichen); Dateien außerhalb von `files` (z. B. `ecosystem.config.js`) bleiben in beiden Richtungen liegen
  - `waitHealthy` gegen einen kleinen `node:http`-Server: 200 nach 300 ms → `true`; nie erreichbar bei 500 ms Zeitlimit → `false`
  - Ende-zu-Ende mit Attrappen-„Server“ (`server/src/index.ts` im Temp-Projekt, das `/api/meta` ausliefert bzw. sofort mit Fehler endet): neue Version startet nicht → nach Rückfall läuft die alte, `result.json.ok === false`
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** Implementieren
- [ ] **Step 4:** PASS; von Hand: `npm start` im Repo startet Elysium wie bisher, `Ctrl+C` beendet beides
- [ ] **Step 5:** Commit `Launcher: restarts the server, swaps files for updates, rolls back on failure`

### Task 6: Update ausführen (`UpdateRunner`), Probelauf, Sperre

**Files:**
- Create: `server/src/core/update-runner.ts`
- Modify: `server/src/config.ts` (`trial: boolean` aus `ELYSIUM_TRIAL=1`), `server/src/app.ts` (bei `trial`: kein `backups.start()`, kein `updates.start()`, keine geplanten Extension-Aufgaben, Webhooks nicht zustellen, `ctx.post` liefert Fehler), `server/src/core/backups.ts` (`create(kind: 'auto' | 'manual' | 'update', label?: string)`; `prune()` lässt `kind === 'update'` der letzten 2 Updates stehen), `server/src/routes/updates.ts`, `server/src/app.ts` (Sperr-Hook)
- Test: `server/test/update-runner.test.ts`

**Interfaces:**
- Consumes: Task 3 (`verifyArchive`, `extractArchive`, `verifyTree`, `changedCoreFiles`, `UpdateError`), Task 4 (`UpdateService`, `ReleaseInfo`), Task 5 (Handover-Format, Exit-Code 75)
- Produces:
  - `type UpdateStep = 'check' | 'download' | 'prepare' | 'trial' | 'backup' | 'handover'`
  - `type UpdateProgress = { version: string; step: UpdateStep; startedAt: string; error: { code: UpdateError['code']; message: string } | null }`
  - `class UpdateRunner { start(version: string, opts: { acceptBreaking: boolean; userId: number }): void; rollback(userId: number): void; get locked(): boolean; get progress(): UpdateProgress | null }`
  - Routen: `POST /api/admin/update/start` `{ version, acceptBreaking }` → 202; `POST /api/admin/update/rollback` → 202. Beide `settings.manage`, 409 `busy` wenn schon eins läuft, 409 `not-allowed` bei `blockers`, 422 wenn `breaking && !acceptBreaking`.
  - Ablauf `start`: Vorprüfen (Node-Version gegen `engines.node` des Manifests/Pakets, freier Platz ≥ 3× Projektgröße ohne Datenordner via `fs.statfs`) → Download (Assets nach `data/updates/<version>/`) → `verifyArchive`, `extractArchive`, `verifyTree` → eigene Extensions (Ordner in `extensionsDir`, die nicht im neuen Manifest unter `extensions/` stehen) und `.env` in den Nebenordner kopieren → `npm ci --omit=dev` (Fallback `npm install --omit=dev`) im Nebenordner → Probelauf: Datenbank per `db.backup` nach `data/updates/trial/elysium.sqlite`, Nebenordner-Server mit `ELYSIUM_TRIAL=1`, `ELYSIUM_DATA_DIR=data/updates/trial`, `ELYSIUM_EXTENSIONS_DIR=<staged>/extensions`, freiem Port starten; gesund = `/api/meta` 200, `/api/delivery/navigation` 200, und `GET /api/admin/extensions`-Äquivalent ohne Fehler – dafür liefert der Server im Probelauf `GET /api/trial/health` → `{ ok: boolean; extensionErrors: { name: string; error: string }[] }` (nur bei `config.trial` registriert) → Sperre an → `ctx.backups.create('update', 'vor Update auf <version>')` → `handover.json` schreiben → Audit → nach 300 ms `process.exit(75)`.
  - Jeder Fehler: `progress.error` setzen, Nebenordner und `trial/` löschen, Sperre aus, Audit. Meldungstexte deutsch und verständlich, z. B. `'Die Extension „{0}“ startet mit Version {1} nicht: {2}'`.
  - Sperr-Hook (`onRequest`): wenn `runner.locked` und Methode ≠ GET/HEAD/OPTIONS und Pfad nicht `/api/auth/*` → 503 `{ error: 'UPDATING', message: 'Elysium CMS wird gerade aktualisiert – bitte versuche es in einer Minute noch einmal.' }`, Header `retry-after: 30`.
  - Nach dem Start liest `UpdateService.status()` `data/updates/result.json` in `lastResult` und schreibt einmalig einen Audit-Eintrag (Erfolg oder Rückfall); `previous` = Inhalt von `previous/.version`.

- [ ] **Step 1: Write the failing test** – mit `fetchReleases`-Attrappe, die auf ein im Test mit `build-release.mjs` (Task 2, `ELYSIUM_SKIP_ADMIN_BUILD=1`) gebautes lokales Paket zeigt (Download über `file://`-fähige Download-Funktion, die als Option injiziert wird); `npm ci` per Option durch eine Attrappe ersetzbar:
  - falsche Prüfsumme → `progress.error.code === 'checksum'`, `data/updates/<version>` existiert nicht mehr, kein `handover.json`
  - Probelauf-Attrappe meldet `extensionErrors: [{ name: 'newsletter', error: 'boom' }]` → `code === 'trial'`, Meldung enthält `newsletter`
  - zweiter `start` während des ersten → 409 `busy`
  - `breaking` ohne `acceptBreaking` → 422
  - Erfolg (Probelauf-Attrappe ok, `process.exit` injiziert) → `handover.json` mit `mode: 'update'`, Sicherung mit `kind: 'update'` existiert, Exit mit 75 angefordert
  - während `locked`: `PUT /api/admin/pages/1` → 503 `UPDATING`; `POST /api/auth/logout` → nicht 503; öffentliches Formular-Absenden → 503
  - im Probelauf-Modus (`config.trial`): `backups.start` und Webhook-Zustellung werden nicht aufgerufen
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** Implementieren
- [ ] **Step 4:** PASS, `npm test` komplett grün
- [ ] **Step 5:** Commit `Update runner: download, verify, trial run on a copy, lock writes, hand over to the launcher`

### Task 7: CLI

**Files:**
- Modify: `server/src/cli.ts` (Befehle `update`, `update --check`, `update --rollback`; Hilfe-Text)
- Test: `server/test/update-cli.test.ts`

**Interfaces:**
- Consumes: `UpdateService`, `UpdateRunner`
- Läuft der Server (Port antwortet auf `/api/meta`), lehnt die CLI ab: „Elysium CMS läuft gerade. Starte das Update im Backend unter Einstellungen → Update, oder beende den Server und versuche es dann erneut.“ Sonst: gleiche Schritte, Fortschritt als Zeilen; statt Exit-Code 75 führt die CLI `swap` aus `server/launcher.mjs` selbst aus und meldet „Fertig – starte Elysium CMS jetzt mit npm start.“

- [ ] **Step 1: Write the failing test:** `update --check` ohne neuere Version → Ausgabe enthält `aktuell`, Exit 0; laufender Attrappen-Server auf dem Port → Exit 1 mit obiger Meldung
- [ ] **Step 2:** FAIL · **Step 3:** implementieren · **Step 4:** PASS
- [ ] **Step 5:** Commit `CLI: update, update --check, update --rollback`

### Task 8: Oberfläche

**Files:**
- Create: `admin/src/views/UpdateView.vue`, `admin/src/lib/update.ts`
- Modify: `admin/src/lib/sections.ts` (`{ to: '/settings/update', label: 'Update', perm: 'settings.manage' }` als letzter Reiter in `settings`), `admin/src/router.ts` (Route `settings/update`, `meta: { perm: 'settings.manage', title: 'Update' }`), `admin/src/components/AppShell.vue` (Punkt an „Einstellungen“), `admin/src/views/DashboardView.vue` (Hinweis), `admin/src/lib/docs.ts` (Abschnitt „Elysium CMS aktualisieren“ im Kapitel Betrieb), `admin/src/locales/*.json`, `*.server.json`, `*.docs.json`

**Interfaces:**
- Consumes: Routen aus Task 4 und 6
- Produces: `useUpdateBadge(): { available: Ref<boolean>; version: Ref<string | null>; refresh(): Promise<void> }` in `admin/src/lib/update.ts` (holt `/api/admin/update/badge` nach dem Anmelden und dann alle 6 h; einmal geteilt für Seitenleiste und Übersicht).

Gestaltung (Stil der übrigen Einstellungs-Reiter, `ViewFrame width="narrow"`):

```
Update
┌───────────────────────────────────────────────────────┐
│ Installiert: 0.5.0        [Nach Updates suchen]        │
│ Zuletzt gesucht: vor 2 Std.                            │
├───────────────────────────────────────────────────────┤
│ ● Version 0.6.0 ist da                    (Beta)       │
│   Was ist neu (Release-Notes, gerendert)               │
│   ⚠ Enthält Änderungen, die Anpassungen nötig machen…  │
│   [ ] Ich habe die Änderungen gelesen                  │
│   ⚠ Diese Dateien hast du geändert: …(falls vorhanden) │
│   [ Jetzt aktualisieren ]                              │
├───────────────────────────────────────────────────────┤
│ Während des Updates: Schrittliste mit Haken/Spinner    │
│   ✓ Herunterladen  ✓ Vorbereiten  ◌ Probelauf …        │
├───────────────────────────────────────────────────────┤
│ Zurück zu 0.5.0  (nur wenn previous vorhanden)         │
└───────────────────────────────────────────────────────┘
```

- Gründe aus `blockers` als verständliche Sätze statt Knopf: Docker („Aktualisiere den Container mit dem neuen Image“), Git („Mit git pull aktualisieren“), ohne Wächter („Starte Elysium CMS mit npm start, dann geht das Update hier mit einem Klick“ + kurzes systemd-Beispiel), Schreibrecht, Prüfung abgeschaltet.
- Fortschritt: alle 1,5 s `GET /api/admin/update` während `progress`; wenn der Server neu startet (Fetch schlägt fehl), Hinweis „Elysium CMS startet neu …“ und weiter abfragen, bis `lastResult` da ist; dann Erfolg/Rückfall-Meldung.
- 503 `UPDATING` überall: `api.ts` zeigt die Server-Meldung wie andere Fehler (bereits übersetzbar über `.server.json`).
- Seitenleiste: kleiner Punkt (`size-2 rounded-full bg-brand`) hinter „Einstellungen“ bzw. auf dem Symbol bei eingeklappter Leiste, wenn `available`.
- Übersicht: schmale Leiste über den Kästen, nur bei `available`: „Version {0} ist da.  Was ist neu? · Jetzt aktualisieren  ✕“; ✕ merkt sich die Version (`storage('update-dismissed', '')`).

- [ ] **Step 1:** Komponenten bauen; `npm run typecheck` grün
- [ ] **Step 2:** `cd admin && npm run i18n -- --missing` → Übersetzungen für alle neuen Texte ergänzen bis 0 fehlend / 0 überzählig
- [ ] **Step 3:** Sichtprüfung mit der Demo-Kopie (Port 4100/5174, Attrappen-Release über `fetchReleases` per Umgebungsvariable `ELYSIUM_UPDATE_FEED=<datei.json>` nur außerhalb von `production`): Punkt sichtbar, Hinweis auf der Übersicht, Reiter zeigt Notizen und Breaking-Hinweis, Blocker-Text „ohne Wächter“
- [ ] **Step 4:** Commit `Settings → Update: notice in sidebar and overview, update assistant`

### Task 9: Installer auf Release-Pakete umstellen

**Files:**
- Modify: `packages/create-elysium-cms/index.mjs`, `README.md` (Installation), `CONTRIBUTING.md` (Abschnitt „Releasing“ für Maintainer: Version in `package.json`, Tag setzen, Notizen mit `### Breaking changes`)
- Test: `server/test/installer-release.test.ts`

**Interfaces:**
- Consumes: Release-Assets und Manifest (Task 2), `verifyArchive`/`extractArchive`-Logik (als kleine Kopie im Installer, da dieser ohne Server-Code läuft)
- Ablauf: neuestes Release (Regeln wie Task 4; ohne installierte Version zählen Pre-Releases, solange es kein stabiles Release gibt) → Tarball laden, Prüfsumme prüfen, entpacken → wie bisher `.env`, `.gitignore`, `name` setzen, `npm install`, Datenbank → Manifest nach `.elysium/manifest.json`. Option `--from-source` nutzt wie bisher den Repo-Stand (für Entwicklung und Tests).

- [ ] **Step 1: Write the failing test:** Installer mit `--from-source --config <json> --no-start` in Temp-Ordner (wie heute möglich) → `.elysium/manifest.json` existiert nicht; mit `ELYSIUM_UPDATE_FEED=<lokale Attrappe>` → `.elysium/manifest.json` existiert und `manifest.version` = Paketversion
- [ ] **Step 2:** FAIL · **Step 3:** implementieren · **Step 4:** PASS
- [ ] **Step 5:** Commit `Installer: install the latest verified release package`

### Task 10: Abschluss

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `cd admin && npm run i18n -- --missing` – alles grün
- [ ] **Step 2:** Ende-zu-Ende von Hand: Temp-Installation aus lokalem Paket `0.5.0`, Attrappen-Feed mit `0.5.1` (lokal gebaut), `npm start`, im Browser aktualisieren → läuft mit 0.5.1; dann Paket `0.5.2` mit absichtlich kaputtem `server/src/index.ts` → automatischer Rückfall auf 0.5.1, Meldung in der Oberfläche
- [ ] **Step 3:** Commit falls Korrekturen
