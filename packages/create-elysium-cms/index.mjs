#!/usr/bin/env node
/**
 * create-elysium-cms – richtet ein neues Elysium-CMS-Projekt komplett im Terminal ein.
 *
 *   npx --allow-git=all github:Schneewittchelchen/elysium-cms meine-seite   (direkt von GitHub; npm 12 verlangt --allow-git)
 *   node packages/create-elysium-cms/index.mjs meine-seite     (aus einem geklonten Repo)
 *
 * Unbeaufsichtigt (CI/Deployment):
 *   npx --allow-git=all github:Schneewittchelchen/elysium-cms meine-seite --config install.json [--no-start]
 *
 * Installiert wird das neueste veröffentlichte Release-Paket (geladen und geprüft in release.mjs); dessen
 * manifest.json landet in .elysium/manifest.json – daran erkennt der Update-Assistent die Programmdateien.
 * Lässt sich kein Paket laden (offline, GitHub-Limit, noch kein Paket veröffentlicht), installiert der Installer
 * stattdessen den Stand, mit dem er selbst geliefert wurde (im Dialog nach Rückfrage, unbeaufsichtigt mit Warnung).
 *
 *   --from-source   gleich den mitgelieferten Stand installieren (Entwicklung, Tests) – ohne Manifest
 *
 * Auf Wunsch legt der Installer neben dem Projekt eine fertige Website an (Vorlage aus starters/: Nuxt, Next.js, React,
 * Vue oder Angular) – im Ordner <projekt>-frontend, eingerichtet auf dieses CMS und dort als Frontend „Dev“ eingetragen.
 * Unbeaufsichtigt: "starter": "nuxt" in der Konfigurationsdatei.
 *
 * Dieser Stand ist das Elysium-CMS-Repo selbst: Von GitHub geladen, liegt der Installer darin unter
 * packages/create-elysium-cms – zwei Ebenen darüber steht das ganze Projekt.
 *
 * Nur für Tests: ELYSIUM_UPDATE_FEED=<datei.json> nimmt mit NODE_ENV=test/development die Releases aus einer Datei,
 * ELYSIUM_INSTALLER_SKIP_NPM=1 lässt die npm-Schritte aus und nennt nur die Befehle.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import * as p from '@clack/prompts';
import { ReleaseError, feedFile, installRelease } from './release.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const positional = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--config');
const fromSource = flag('--from-source');
/** Nur für Tests: npm-Schritte (Abhängigkeiten, Oberfläche bauen, Datenbank) auslassen und nur die Befehle nennen */
const skipNpm = process.env.ELYSIUM_INSTALLER_SKIP_NPM === '1';

const SKIP = new Set(['node_modules', 'data', 'dist', '.git', '.idea', '.vscode', '.claude', 'graphify-out', '.papierkorb', 'coverage', 'packages', '.env', '.DS_Store', 'site', '.nuxt', '.output', '.next', '.angular']);
const isWin = process.platform === 'win32';
/** Lokale Reste, die nie ins neue Projekt gehören: jede .env-Variante, gepackte Installer, Logs, Datenbanken */
const isLocalLeftover = (name) => SKIP.has(name) || /^\.env(\..*)?$/.test(name) || /\.(tgz|log|sqlite|sqlite3)(-shm|-wal)?$/i.test(name);

// ---------------------------------------------------------------- Hilfen

function findTemplate() {
  if (process.env.ELYSIUM_TEMPLATE) return path.resolve(process.env.ELYSIUM_TEMPLATE);
  const bundled = path.join(here, 'template');
  if (fs.existsSync(path.join(bundled, 'server', 'package.json'))) return bundled;
  const repo = path.resolve(here, '..', '..'); // lokale Entwicklung im Elysium-CMS-Repo
  if (fs.existsSync(path.join(repo, 'server', 'package.json'))) return repo;
  return null;
}

/**
 * Dateien, die Git im mitgelieferten Stand verwaltet (relative Pfade) – oder null, wenn der Stand kein eigenes
 * Git-Repo ist (Paket von npm, Download ohne .git). Liegt er in einem fremden Repo, zählt das nicht.
 */
function gitFiles(dir) {
  try {
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    if (fs.realpathSync(git('rev-parse', '--show-toplevel').trim()) !== fs.realpathSync(dir)) return null;
    const files = git('ls-files', '-z', '--cached').split('\0').filter(Boolean);
    return files.length ? files : null;
  } catch {
    return null;
  }
}

/**
 * Mitgelieferten Stand ins Projekt kopieren. Aus einem Git-Repo nur, was Git verwaltet – so landet nichts, was
 * zufällig im Ordner liegt (eine .env.local mit Passwörtern, ein Export, eine alte Datenbank). Ohne Git alles außer
 * lokalen Resten.
 */
function copySource(from, to) {
  const files = gitFiles(from);
  if (!files) {
    fs.cpSync(from, to, { recursive: true, filter: (src) => !isLocalLeftover(path.basename(src)) });
    return;
  }
  for (const file of files) {
    if (file.split('/').some(isLocalLeftover)) continue;
    const src = path.join(from, file);
    // gelöscht, aber noch nicht eingecheckt – oder kein normales File (Verweis): auslassen
    if (!fs.lstatSync(src, { throwIfNoEntry: false })?.isFile()) continue;
    fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    fs.copyFileSync(src, path.join(to, file));
  }
}

function run(cmd, args, { cwd, input, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, shell: isWin, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    if (input) child.stdin.end(input);
    else child.stdin.end();
    child.on('close', (code) => resolve({ code, output }));
  });
}

/** npm aufrufen – im Testmodus (ELYSIUM_INSTALLER_SKIP_NPM=1) nur den Befehl nennen und Erfolg melden */
async function npm(args, opts) {
  if (!skipNpm) return run('npm', args, opts);
  p.log.info(`Testmodus, übersprungen: npm ${args.join(' ')}`);
  return { code: 0, output: '{"ok":true}' };
}

function bail(value) {
  if (p.isCancel(value)) {
    p.cancel('Abgebrochen – es wurde nichts angelegt.');
    process.exit(1);
  }
  return value;
}

const required = (v) => (v && v.trim() ? undefined : 'Pflichtfeld');
const validEmail = (v) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v ?? '') ? undefined : 'Ungültige E-Mail-Adresse');
const validUrl = (v) => {
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) ? undefined : 'Nur http(s)-Adressen';
  } catch {
    return 'Ungültige URL – z. B. https://www.example.com';
  }
};
const validPassword = (v) => {
  if (!v || v.length < 10) return 'Mindestens 10 Zeichen';
  if (new Set(v).size < 5) return 'Das Passwort ist zu einfach';
  return undefined;
};
const titleCase = (s) => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Mitgelieferte Extensions, die der Installer zum Einschalten anbietet (sofern die Vorlage sie enthält) */
const EXTENSIONS = [
  { value: 'forms', label: 'Formulare', hint: 'Element „Formular“ (Kontakt, Anfrage …) – Einsendungen landen im Backend' },
  { value: 'ai-pages', label: 'Seiten-Assistent (KI)', hint: 'Seiten anlegen, füllen und übersetzen – über Claude Code oder Codex auf diesem Rechner oder einen API-Schlüssel (Anthropic, OpenAI, Gemini …)' },
];
const validName = (v) => typeof v === 'string' && /^[a-z][a-z0-9-]{1,40}$/.test(v);

/**
 * Website-Vorlagen (starters/<value>). `port`: ab hier sucht der Installer einen freien Port für die Entwicklung,
 * `portFlag`: so nimmt das jeweilige Werkzeug ihn im Skript „dev“ entgegen.
 */
const STARTERS = [
  { value: 'nuxt', label: 'Nuxt', hint: 'Vue – auf dem Server gerendert', port: 3000, portFlag: '--port' },
  { value: 'next', label: 'Next.js', hint: 'React – auf dem Server gerendert', port: 3000, portFlag: '-p' },
  { value: 'react', label: 'React', hint: 'mit Vite', port: 3000, portFlag: '--port' },
  { value: 'vue', label: 'Vue', hint: 'mit Vite', port: 3000, portFlag: '--port' },
  { value: 'angular', label: 'Angular', hint: '', port: 4200, portFlag: '--port' },
];
const starterOf = (value) => STARTERS.find((st) => st.value === value);

async function askPassword() {
  for (;;) {
    const pw = bail(await p.password({ message: 'Passwort (mind. 10 Zeichen)', mask: '•', validate: validPassword }));
    const repeat = bail(await p.password({ message: 'Passwort wiederholen', mask: '•' }));
    if (pw === repeat) return pw;
    p.log.error('Die Passwörter stimmen nicht überein – bitte noch einmal.');
  }
}

/** Ist der Port auf diesem Rechner frei? (Läuft dort schon etwas – z. B. ein anderes Elysium CMS –, startet der Server nicht.) */
function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const probe = net.createServer();
    // Gibt es die Adresse auf diesem Rechner gar nicht (kein IPv6), kann dort auch nichts laufen
    probe.once('error', (err) => resolve(err.code === 'EADDRNOTAVAIL' || err.code === 'EAFNOSUPPORT'));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(Number(port), host);
  });
}
/** Der nächste freie Port ab `start` */
async function nextFreePort(start) {
  for (let port = Number(start); port <= 65535; port++) if (await portFree(port)) return port;
  return Number(start);
}
/**
 * Der nächste Port ab `start`, der für die Entwicklung einer Website frei ist – weder das CMS noch etwas anderes läuft
 * dort. Entwicklungs-Server hören je nach Werkzeug auf IPv4 oder IPv6, deshalb zählen beide.
 */
async function nextFreeFrontendPort(start, cmsPort) {
  for (let port = Number(start); port <= 65535; port++) {
    if (port !== Number(cmsPort) && (await portFree(port)) && (await portFree(port, '::1'))) return port;
  }
  return Number(start);
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : isWin ? 'start' : 'xdg-open';
  spawn(cmd, [url], { shell: isWin, stdio: 'ignore', detached: true }).unref();
}

// ---------------------------------------------------------------- Ablauf

// Der mitgelieferte Stand: für --from-source und als Rückfall, wenn sich kein Release-Paket laden lässt
const template = findTemplate();
const NO_TEMPLATE = 'Elysium-CMS-Vorlage nicht gefunden. Starte den Installer mit „npx --allow-git=all github:Schneewittchelchen/elysium-cms“ oder setze ELYSIUM_TEMPLATE auf den Pfad eines Elysium-CMS-Repos.';
if (!template && fromSource) {
  console.error(NO_TEMPLATE);
  process.exit(1);
}

const configFile = option('--config');
let answers;

if (configFile) {
  // Unbeaufsichtigt: alle Antworten aus einer JSON-Datei
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(path.resolve(configFile), 'utf8'));
  } catch (err) {
    // Tippfehler im Pfad oder kaputtes JSON: sagen, was los ist, statt mit einer Fehlerspur abzubrechen
    console.error(err.code === 'ENOENT' ? `Die Konfigurationsdatei „${configFile}“ gibt es nicht.` : `Die Konfigurationsdatei „${configFile}“ ist kein gültiges JSON: ${err.message}`);
    process.exit(1);
  }
  answers = {
    dir: positional[0] ?? cfg.dir ?? 'elysium-site',
    siteName: cfg.site?.name ?? 'Meine Website',
    port: String(cfg.port ?? 4000),
    frontends: Array.isArray(cfg.site?.frontends) ? cfg.site.frontends : [],
    adminName: cfg.admin?.name,
    email: cfg.admin?.email,
    password: cfg.admin?.password,
    demoContent: cfg.demoContent ?? true,
    extensions: Array.isArray(cfg.extensions) ? cfg.extensions.filter(validName) : [],
    starter: cfg.starter ?? '',
  };
  if (answers.starter && !starterOf(answers.starter)) {
    console.error(`Konfiguration: starter – „${String(answers.starter).slice(0, 40)}“ gibt es nicht. Möglich sind: ${STARTERS.map((st) => st.value).join(', ')}.`);
    process.exit(1);
  }
  for (const [key, check] of [['adminName', required], ['email', validEmail], ['password', validPassword]]) {
    const err = check(answers[key]);
    if (err) {
      console.error(`Konfiguration: ${key} – ${err}`);
      process.exit(1);
    }
  }
} else {
  console.log();
  p.intro(' Elysium CMS · neues Projekt ');

  const dir = positional[0] ??
    bail(
      await p.text({
        message: 'Wie soll der Projektordner heißen?',
        placeholder: 'meine-seite',
        defaultValue: 'elysium-site',
        validate: (v) => (v && !/^[\w.-]+$/.test(v) ? 'Nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich' : undefined),
      }),
    );

  p.log.step('Website');
  const siteName = bail(await p.text({ message: 'Name der Website', initialValue: titleCase(path.basename(dir)), validate: required }));
  // Vorschlag: 4000 – oder der nächste freie Port, falls dort schon etwas läuft
  let port = String(await nextFreePort(4000));
  for (;;) {
    port = bail(
      await p.text({
        message: 'Port des Backends',
        initialValue: port,
        validate: (v) => (/^\d+$/.test(v) && +v >= 1024 && +v <= 65535 ? undefined : 'Port zwischen 1024 und 65535'),
      }),
    );
    if (await portFree(port)) break;
    const free = await nextFreePort(Number(port) + 1);
    p.log.warn(`Auf Port ${port} läuft schon etwas. Frei wäre zum Beispiel ${free}.`);
    port = String(free);
  }

  p.log.step('Website-Vorlage');
  const starter = bail(
    await p.select({
      message: 'Soll ich eine fertige Website mit anlegen? Sie zeigt die Inhalte aus Elysium CMS und lässt sich im Backend direkt bearbeiten.',
      options: [...STARTERS.map(({ value, label, hint }) => ({ value, label, ...(hint ? { hint } : {}) })), { value: '', label: 'Nein', hint: 'ich baue meine Website selbst' }],
      initialValue: 'nuxt',
    }),
  );

  p.log.step('Frontends (optional – Enter überspringt)');
  const frontends = [];
  // Mit Vorlage steht die Adresse für die Entwicklung fest – der Installer trägt sie selbst als „Dev“ ein
  for (const name of starter ? ['Live', 'Staging'] : ['Live', 'Staging', 'Dev']) {
    const url = bail(await p.text({ message: `${name}-URL`, placeholder: name === 'Dev' ? 'http://localhost:3000' : `https://${name === 'Live' ? 'www' : 'staging'}.example.com`, validate: validUrl }));
    if (url) frontends.push({ name, url });
  }

  p.log.step('Dein Administrator-Zugang');
  const adminName = bail(await p.text({ message: 'Dein Name', validate: required }));
  const email = bail(await p.text({ message: 'E-Mail (Login)', validate: validEmail }));
  const password = await askPassword();

  const demoContent = bail(await p.confirm({ message: 'Beispielseiten anlegen? (empfohlen zum Ausprobieren)', initialValue: true }));

  // Nur anbieten, was die Vorlage wirklich mitbringt (ohne Vorlage: alle – das Release-Paket enthält sie)
  const offered = template ? EXTENSIONS.filter((e) => fs.existsSync(path.join(template, 'extensions', e.value))) : EXTENSIONS;
  const extensions = offered.length
    ? bail(
        await p.multiselect({
          message: 'Welche Erweiterungen sollen gleich eingeschaltet sein? (Leertaste wählt, Enter bestätigt – später jederzeit unter „Extensions“ änderbar)',
          options: offered,
          initialValues: offered.filter((e) => e.value === 'forms').map((e) => e.value),
          required: false,
        }),
      )
    : [];

  answers = { dir, siteName, port, frontends, adminName, email, password, demoContent, extensions, starter };

  p.note(
    [
      `Ordner      ${path.resolve(answers.dir)}`,
      `Version     ${fromSource ? 'mitgelieferter Stand (--from-source)' : 'neueste veröffentlichte Version'}`,
      `Website     ${siteName}`,
      `Vorlage     ${starter ? `${starterOf(starter).label} – im Ordner ${path.resolve(`${answers.dir}-frontend`)}` : '–'}`,
      `Backend     http://localhost:${port}/admin/`,
      `API         http://localhost:${port}/page/…`,
      `Frontends   ${frontends.length ? frontends.map((f) => `${f.name} ${f.url}`).join(', ') : '–'}`,
      `Extensions  ${extensions.length ? extensions.map((name) => EXTENSIONS.find((e) => e.value === name)?.label ?? name).join(', ') : '–'}`,
      `Login       ${email}`,
    ].join('\n'),
    'Zusammenfassung',
  );
  if (!bail(await p.confirm({ message: 'Alles richtig? Dann lege ich los.', initialValue: true }))) {
    p.cancel('Abgebrochen – es wurde nichts angelegt.');
    process.exit(0);
  }
}

const target = path.resolve(answers.dir);
if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
  p.cancel(`Der Ordner ${target} existiert bereits und ist nicht leer.`);
  process.exit(1);
}
// Die Website liegt neben dem Projekt, nicht darin: eigener Ordner, eigenes Git, eigenes Deployment
const starter = starterOf(answers.starter);
const frontendDir = `${target}-frontend`;
if (starter && fs.existsSync(frontendDir) && fs.readdirSync(frontendDir).length > 0) {
  p.cancel(`Der Ordner ${frontendDir} für die Website existiert bereits und ist nicht leer.`);
  process.exit(1);
}

// Port und Ordner landen in .env, im Dateisystem und (mit --start) in einem Befehl – deshalb immer prüfen,
// auch wenn sie per --config oder als Argument kamen und der Dialog übersprungen wurde.
if (!/^\d{2,5}$/.test(String(answers.port)) || Number(answers.port) < 1 || Number(answers.port) > 65535) {
  console.error('Der Port muss eine Zahl zwischen 1 und 65535 sein.');
  process.exit(1);
}
if (typeof answers.dir !== 'string' || !/^[\w.\/\\:~ -]+$/.test(answers.dir)) {
  console.error('Der Projektordner enthält unzulässige Zeichen.');
  process.exit(1);
}

// Adresse der Website in der Entwicklung: fester Port, damit sie im CMS unter „Frontends“ stimmt
const frontendUrl = starter ? `http://localhost:${await nextFreeFrontendPort(starter.port, answers.port)}` : null;

const s = p.spinner();
const targetExisted = fs.existsSync(target);

// 1. Release-Paket laden, prüfen und entpacken (bei Erfolg liegen alle Dateien und .elysium/manifest.json im Ordner)
let release = null;
if (!fromSource) {
  const feed = feedFile();
  // Nicht still: Aus einer Datei bindet nichts das Paket an GitHub
  if (feed) p.log.warn(`Versionen aus der Datei ${feed} statt von GitHub (ELYSIUM_UPDATE_FEED)`);
  s.start('Neueste Version herunterladen und prüfen');
  try {
    release = await installRelease(target, { feed, onStatus: (version) => s.message(`Version ${version} herunterladen und prüfen`) });
    s.stop(`Version ${release.version} heruntergeladen und geprüft`);
  } catch (err) {
    if (!(err instanceof ReleaseError)) throw err;
    if (err.untrusted) {
      // Kein Rückfall: Hier stimmt etwas mit dem Release nicht – das soll niemand übersehen
      s.stop('Installation abgebrochen', 1);
      p.log.error(err.message);
      if (err.detail) p.log.message(`Einzelheiten: ${err.detail}`);
      if (!targetExisted) fs.rmSync(target, { recursive: true, force: true });
      p.cancel('Es wurde nichts installiert. Bitte melde das: https://github.com/Schneewittchelchen/elysium-cms/issues');
      process.exit(1);
    }
    if (!template) {
      s.stop(err.noRelease ? 'Noch keine veröffentlichte Version' : 'Die neueste Version ließ sich nicht herunterladen', 1);
      if (!err.noRelease) p.log.warn(err.message);
      p.cancel(NO_TEMPLATE);
      process.exit(1);
    }
    if (err.noRelease) {
      // Der Normalfall, bis das erste Release mit Paket erscheint – kein Fehler, keine Rückfrage
      s.stop('Noch keine veröffentlichte Version – nehme den mitgelieferten Stand.');
    } else {
      s.stop('Die neueste Version ließ sich nicht herunterladen', 1);
      p.log.warn(err.message);
      if (err.detail) p.log.message(`Einzelheiten: ${err.detail}`);
      const fallback = 'Stattdessen kann ich den Stand installieren, mit dem dieser Installer geliefert wurde. Er funktioniert genauso – nur kann das erste Update dann nicht erkennen, ob jemand Programmdateien verändert hat.';
      if (configFile) {
        p.log.warn(`${fallback} Das mache ich jetzt.`);
      } else {
        p.log.message(fallback);
        if (!bail(await p.confirm({ message: 'Den mitgelieferten Stand installieren?', initialValue: true }))) {
          if (!targetExisted) fs.rmSync(target, { recursive: true, force: true });
          p.cancel('Abgebrochen – es wurde nichts angelegt.');
          process.exit(1);
        }
      }
    }
  }
}

s.start('Projekt anlegen');
fs.mkdirSync(target, { recursive: true });
if (!release) {
  // Mitgelieferter Stand, ohne lokale Reste: Abhängigkeiten, Daten, .env-Dateien, gepackte Installer, Datenbanken
  copySource(template, target);
}
if (fs.existsSync(path.join(target, '_gitignore'))) fs.renameSync(path.join(target, '_gitignore'), path.join(target, '.gitignore'));
// npm lässt .gitignore beim Laden von GitHub weg – ohne sie landeten Datenbank und Uploads leicht in Git
if (!fs.existsSync(path.join(target, '.gitignore'))) {
  fs.writeFileSync(
    path.join(target, '.gitignore'),
    ['node_modules/', 'dist/', 'data/', '*.sqlite', '*.sqlite-*', '.DS_Store', '.env', '.env.*', 'coverage/', '*.tgz', 'extensions/.papierkorb/', ''].join('\n'),
  );
}
const rootPkgPath = path.join(target, 'package.json');
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
const projectName = path.basename(target).toLowerCase().replace(/[^a-z0-9._-]/g, '-');
rootPkg.name = projectName;
if (!release) {
  // Das neue Projekt ist eine eigene Website, nicht das Elysium-CMS-Repo: ohne dessen Installer-Eintrag und Repo-Angaben.
  // (Das Release-Paket ist schon so bereinigt – dort ändert sich nur der Name, sonst hielte der Update-Assistent die
  // package.json für eine veränderte Programmdatei.)
  delete rootPkg.bin;
  delete rootPkg.repository;
  delete rootPkg.homepage;
  delete rootPkg.bugs;
  if (rootPkg.dependencies) {
    delete rootPkg.dependencies['@clack/prompts'];
    if (!Object.keys(rootPkg.dependencies).length) delete rootPkg.dependencies;
  }
  rootPkg.private = true;
  if (rootPkg.scripts) delete rootPkg.scripts['pack:installer']; // der Installer selbst wird nicht mitkopiert
}
fs.writeFileSync(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`);
// Lock-Datei des Release-Pakets: denselben Namen eintragen, damit `npm ci` sie als passend ansieht
const lockPath = path.join(target, 'package-lock.json');
const useCi = !!release && fs.existsSync(lockPath);
if (useCi) {
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.name = projectName;
    if (lock.packages?.['']) lock.packages[''].name = projectName;
    fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  } catch {
    // unlesbar: dann richtet npm sie beim Installieren selbst
  }
}
fs.writeFileSync(
  path.join(target, '.env'),
  [
    '# Elysium CMS – Konfiguration (wird beim Start automatisch geladen)',
    `PORT=${answers.port}`,
    'HOST=127.0.0.1',
    `ELYSIUM_PUBLIC_URL=http://localhost:${answers.port}`,
    '# Hinter einem Reverse Proxy auf diesem Rechner (Produktion): HOST bleibt 127.0.0.1, dem Proxy wird geglaubt',
    '# ELYSIUM_TRUST_PROXY=loopback',
    '# ELYSIUM_PUBLIC_URL=https://cms.example.com',
    '',
    '# KI-Funktionen (Extension „Seiten-Assistent“): Anbieter und Schlüssel stellst du im Backend unter',
    '# Einstellungen → KI ein. Ohne Auswahl nutzt Elysium CMS Claude Code oder Codex auf diesem Rechner.',
    '# Liegt ein Programm an einem ungewöhnlichen Ort, oder sollen Schlüssel hier statt im Backend stehen:',
    '# ELYSIUM_CLAUDE_BIN=/pfad/zu/claude',
    '# ELYSIUM_CODEX_BIN=/pfad/zu/codex',
    '# ANTHROPIC_API_KEY=…',
    '# OPENAI_API_KEY=…',
    '# GEMINI_API_KEY=…',
    '',
  ].join('\n'),
  { mode: 0o600 },
);
s.stop('Projekt angelegt');

// 1b. Website-Vorlage neben das Projekt legen und auf dieses CMS einrichten
let frontendReady = false;
if (starter) {
  // Die Vorlagen kommen mit dem Paket; fehlen sie dort (ältere Version), nimmt der Installer seine eigenen
  const source = [path.join(target, 'starters', starter.value), ...(template ? [path.join(template, 'starters', starter.value)] : [])].find((dir) => fs.existsSync(path.join(dir, 'package.json')));
  if (!source) {
    p.log.warn(`Diese Version bringt noch keine Website-Vorlagen mit – ${starter.label} wurde nicht angelegt. Nach dem nächsten Update liegen sie im Projekt unter starters/.`);
  } else {
    s.start(`Website anlegen (${starter.label})`);
    fs.cpSync(source, frontendDir, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) && !/^\.env(\..*)?$/.test(path.basename(src)) && !/\.(log|tsbuildinfo)$/i.test(path.basename(src)) && path.basename(src) !== 'package-lock.json' });
    const pkgPath = path.join(frontendDir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.name = `${projectName}-frontend`;
    // Fester Port: Unter dieser Adresse kennt das CMS die Website („Frontends“ → Dev)
    if (pkg.scripts?.dev) pkg.scripts.dev = `${pkg.scripts.dev.replace(/\s+(--port|-p)[ =]\d+/g, '')} ${starter.portFlag} ${new URL(frontendUrl).port}`;
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    // .env aus env.example: Adresse dieses CMS und der Name, unter dem es die Website kennt
    const example = path.join(frontendDir, 'env.example');
    const lines = fs.existsSync(example) ? fs.readFileSync(example, 'utf8').split(/\r?\n/) : [];
    const env = lines
      .filter((line) => !/^#\s*Nach \.env kopieren/.test(line))
      .map((line) => line.replace(/^([A-Z_]*ELYSIUM_URL)=.*$/, `$1=http://localhost:${answers.port}`).replace(/^([A-Z_]*ELYSIUM_ENV)=.*$/, '$1=Dev'));
    fs.writeFileSync(path.join(frontendDir, '.env'), env.join('\n'));
    // npm lässt .gitignore in einem veröffentlichten Paket weg – ohne sie landeten Abhängigkeiten und .env leicht in Git
    if (!fs.existsSync(path.join(frontendDir, '.gitignore'))) {
      fs.writeFileSync(path.join(frontendDir, '.gitignore'), ['node_modules', '.nuxt', '.output', '.next', '.angular', 'dist', '*.log', '.DS_Store', '.env', '.env.*', ''].join('\n'));
    }
    frontendReady = true;
    s.stop(`Website angelegt (${starter.label})`);
  }
}

// 2. Abhängigkeiten – mit Lock-Datei des Release-Pakets genau die geprüften Versionen (npm ci)
s.start('Abhängigkeiten installieren (kann eine Minute dauern)');
let res = await npm([useCi ? 'ci' : 'install', '--no-audit', '--no-fund'], { cwd: target });
if (res.code !== 0 && useCi) {
  // Passt die Lock-Datei doch nicht (z. B. andere npm-Version), richtet npm install sie neu ein
  s.message('Abhängigkeiten installieren – zweiter Versuch');
  res = await npm(['install', '--no-audit', '--no-fund'], { cwd: target });
}
if (res.code !== 0) {
  s.stop('npm install fehlgeschlagen', 1);
  console.error(res.output.slice(-3000));
  process.exit(1);
}
s.stop('Abhängigkeiten installiert');

// 2b. Abhängigkeiten der Website – scheitert das, bleibt das CMS trotzdem fertig eingerichtet
let frontendInstalled = false;
if (frontendReady) {
  s.start('Abhängigkeiten der Website installieren (kann eine Minute dauern)');
  const fe = await npm(['install', '--no-audit', '--no-fund'], { cwd: frontendDir });
  frontendInstalled = fe.code === 0;
  if (frontendInstalled) s.stop('Abhängigkeiten der Website installiert');
  else {
    s.stop('Die Abhängigkeiten der Website ließen sich nicht installieren', 1);
    p.log.warn(`Hole das später nach: cd ${path.relative(process.cwd(), frontendDir) || '.'} && npm install`);
  }
}

// 3. Admin bauen – das Release-Paket bringt die Oberfläche fertig gebaut mit
if (fs.existsSync(path.join(target, 'admin', 'dist', 'index.html'))) {
  p.log.success('Backend-Oberfläche liegt fertig bei');
} else {
  s.start('Backend-Oberfläche bauen');
  res = await npm(['run', 'build'], { cwd: target });
  if (res.code !== 0) {
    s.stop('Build fehlgeschlagen', 1);
    console.error(res.output.slice(-3000));
    process.exit(1);
  }
  s.stop('Backend-Oberfläche gebaut');
}

// 4. Installation (Passwort geht über stdin, nie über Kommandozeile oder Datei)
s.start('Elysium CMS installieren');
// Mit Vorlage kennt das CMS die Website: als Frontend „Dev“ unter ihrer Adresse und mit ihrem Framework (dafür erzeugt
// es später das Gerüst eines Inhaltstyps). Nur, wenn sie wirklich angelegt wurde.
const siteInput = frontendReady
  ? { name: answers.siteName, framework: starter.value, frontends: [{ name: 'Dev', url: frontendUrl }, ...answers.frontends.filter((f) => f?.name !== 'Dev')] }
  : { name: answers.siteName, frontends: answers.frontends };
if (skipNpm) p.log.info(`Testmodus, Website: ${JSON.stringify(siteInput)}`);
res = await npm(['run', '--silent', 'cli', '--', 'install', '--json'], {
  cwd: target,
  input: JSON.stringify({
    site: siteInput,
    admin: { name: answers.adminName, email: answers.email, password: answers.password },
    demoContent: answers.demoContent,
    extensions: answers.extensions,
  }),
});
if (res.code !== 0 || !res.output.includes('"ok":true')) {
  s.stop('Installation fehlgeschlagen', 1);
  console.error(res.output.slice(-3000));
  process.exit(1);
}
s.stop('Elysium CMS installiert');

const adminUrl = `http://localhost:${answers.port}/admin/`;
p.note(
  [
    `cd ${path.relative(process.cwd(), target) || '.'}`,
    'npm start          # Produktion: alles auf einem Port',
    'npm run dev        # Entwicklung mit Hot Reload (Admin auf :5173)',
    '',
    `Backend   ${adminUrl}`,
    `Doku      ${adminUrl}docs   (im Backend unter „Infos“)`,
    `API       http://localhost:${answers.port}/page/produkte`,
    `Typen     http://localhost:${answers.port}/api/delivery/types.ts`,
    `KI (MCP)  http://localhost:${answers.port}/api/mcp   (braucht einen Agent-Token)`,
    ...(frontendReady
      ? [
          '',
          `Website (${starter.label}) – in einem zweiten Terminal:`,
          `cd ${path.relative(process.cwd(), frontendDir) || '.'}`,
          ...(frontendInstalled ? [] : ['npm install']),
          `npm run dev        # ${frontendUrl}`,
          'Im Backend unter „Visuell bearbeiten“ bearbeitest du sie direkt auf der Seite.',
        ]
      : []),
    '',
    'Gesichert wird täglich von selbst nach data/backups (Einstellungen → Sicherungen).',
    'Verwaltung: npm run cli -- help   (u. a. backup, restore, create-user)',
  ].join('\n'),
  'So geht’s weiter',
);

const startNow = configFile ? !flag('--no-start') && flag('--start') : bail(await p.confirm({ message: 'Jetzt starten und im Browser öffnen?', initialValue: true }));

if (!startNow) {
  p.outro(`Fertig. Viel Spaß mit ${answers.siteName}!`);
  process.exit(0);
}

// Ist der Port inzwischen belegt, nicht starten – sonst bricht der Server mit einer Fehlerspur ab
if (!(await portFree(answers.port))) {
  p.log.warn(`Auf Port ${answers.port} läuft schon etwas – Elysium CMS kann dort nicht starten.`);
  p.outro(`Fertig installiert. Ändere PORT und ELYSIUM_PUBLIC_URL in ${path.join(path.relative(process.cwd(), target) || '.', '.env')} und starte dann mit „npm start“.`);
  process.exit(0);
}

p.outro(`Starte Elysium CMS … (beenden mit Strg+C)`);
const server = spawn('npm', ['start'], { cwd: target, stdio: 'inherit', shell: isWin });
setTimeout(() => openBrowser(`${adminUrl}login`), 2500);
server.on('close', (code) => process.exit(code ?? 0));
