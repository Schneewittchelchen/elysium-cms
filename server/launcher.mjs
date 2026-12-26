#!/usr/bin/env node
/**
 * Wächter für Elysium CMS – das ist `npm start`.
 *
 * Startet den Server als Kindprozess und reicht Strg+C/SIGTERM an ihn weiter. Endet der Server mit dem
 * Neustart-Code 75, liest der Wächter `data/updates/handover.json` und tauscht erst jetzt – der Server ist beendet,
 * keine Datei ist gesperrt (auch unter Windows) – die Programmdateien aus. Danach startet er die neue Version und
 * wartet, bis sie unter `/api/meta` antwortet. Kommt sie nicht hoch, stellt er Dateien und Datenbank zurück und
 * startet wieder die alte Version. Das Ergebnis steht in `data/updates/result.json`.
 *
 * Hat die CLI ein Update vorbereitet (`npm run cli -- update`, Übergabe mit `prepared: true`), während der Server
 * nicht lief, setzt der Wächter es beim Start genauso ein – Tausch, Prüfung, notfalls Rückfall.
 *
 * Bewusst nur Node-Bordmittel (`node:`): Der Wächter lädt nichts aus node_modules, hält also keine nativen Module
 * offen und läuft weiter, wenn die neue Version oder ihr node_modules kaputt ist.
 *
 * Hat ein Update den Wächter selbst erneuert (`server/launcher.mjs` auf der Platte ist nicht mehr der geladene), übergibt
 * er beim nächsten Neustart-Wunsch (Code 75) an den neuen: Er startet ihn als Kindprozess mit `--after-restart`, reicht
 * Signale weiter und endet mit dessen Code. Der neue liest die Übergabe – so tauscht nie ein veralteter Wächter.
 *
 * Aufbewahrt wird die alte Version in `data/updates/previous/`: die Dateien in ihrer Ordnerstruktur, `.version`
 * (Versionsnummer) und `.swap.json` (was wohin verschoben wurde – damit lässt sich jeder Stand zurückdrehen, auch ein
 * unterbrochener).
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

/** Mit diesem Code bittet der Server um einen Neustart (mit oder ohne Update) */
export const RESTART_CODE = 75;
/** So lange darf eine neue Version brauchen, bis sie antwortet */
export const HEALTH_TIMEOUT_MS = 60_000;
/**
 * Probezeit: So lange muss die neue Version nach der ersten gesunden Antwort weiterlaufen, bevor das Update als
 * gelungen gilt. Beendet sie sich in dieser Zeit, kommt die vorherige Version zurück (samt Datenbank).
 */
export const PROBATION_MS = 20_000;
/** So lange darf das Zurückspielen einer Sicherung dauern, dann wird es abgebrochen (und von Hand nachgeholt) */
export const RESTORE_TIMEOUT_MS = 10 * 60_000;
/**
 * Stand dieses Wächters – geht als `ELYSIUM_LAUNCHER_VERSION` an den Server (siehe `LAUNCHER_VERSION` in
 * server/src/config.ts). Daran erkennt der Server einen Wächter von vor 0.9, der nach dem Update weiterläuft.
 * `ELYSIUM_LAUNCHER` bleibt `1`: Eine nach einem Rückfall wieder laufende ältere Version erkennt nur diesen Wert.
 */
export const LAUNCHER_VERSION = 2;
/** So lange bekommt der Server nach SIGTERM, bevor er hart beendet wird */
const STOP_GRACE_MS = 10_000;

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = '.swap.json';
const VERSION_FILE = '.version';

// ---------------------------------------------------------------------------------------------------------------
// Umgebung – gleiche Regeln wie server/src/config.ts

/** Elysium CMS hieß früher „Mediend“: alte Variablen (MEDIEND_…) gelten weiter, solange keine neue gesetzt ist */
function adoptLegacyEnv(env) {
  for (const [key, value] of Object.entries(env)) {
    const renamed = key.startsWith('MEDIEND_') ? `ELYSIUM_${key.slice('MEDIEND_'.length)}` : null;
    if (renamed && env[renamed] === undefined) env[renamed] = value;
  }
}

/** Umgebung, wie der Server sie sieht: `env` plus `.env` im Projektordner (bereits gesetzte Variablen gewinnen) */
export function serverEnv(root, env = process.env) {
  const view = { ...env };
  adoptLegacyEnv(view);
  const envFile = path.join(root, '.env');
  if (view.ELYSIUM_SKIP_ENV_FILE !== '1' && fs.existsSync(envFile)) {
    try {
      for (const [key, value] of Object.entries(parseEnv(fs.readFileSync(envFile, 'utf8')))) {
        if (view[key] === undefined) view[key] = value;
      }
    } catch {
      // Unlesbare .env: wie ohne – der Server meldet das selbst
    }
  }
  adoptLegacyEnv(view);
  return view;
}

/** Adresse, unter der der Server antwortet (für die Gesundheitsprüfung) */
export function serverUrl(root, env = process.env) {
  const view = serverEnv(root, env);
  let host = view.HOST ?? '127.0.0.1';
  // Lauscht er auf allen Adressen, ist er jedenfalls lokal erreichbar
  if (host === '' || host === '0.0.0.0' || host === '::') host = '127.0.0.1';
  if (host.includes(':')) host = `[${host}]`;
  return `http://${host}:${Number(view.PORT ?? 4000)}`;
}

/** Datenordner wie beim Server – relative Angaben gelten wie dort ab `<root>/server` */
export function dataDir(root, env = process.env) {
  const view = serverEnv(root, env);
  return path.resolve(root, 'server', view.ELYSIUM_DATA_DIR ?? path.join(root, 'data'));
}

/** `data/updates/` – hier liegen Übergabe, Ergebnis und die aufbewahrte vorherige Version */
export const updatesDir = (root, env = process.env) => path.join(dataDir(root, env), 'updates');

// ---------------------------------------------------------------------------------------------------------------
// Dateien tauschen

const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) ?? null;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Schreibt über eine Zwischendatei – wer mitliest, sieht nie eine halbe Datei. Und so, dass sie einen Stromausfall
 * übersteht: Inhalt auf die Platte (fsync), umbenennen, dann den Ordner synchronisieren. Das Letzte geht nicht überall
 * (Windows lässt Ordner nicht so öffnen) – dann ohne.
 */
function writeDurable(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  let dirFd;
  try {
    dirFd = fs.openSync(dir, 'r');
    fs.fsyncSync(dirFd);
  } catch {
    // Ordner lassen sich hier nicht synchronisieren (z. B. EPERM/EISDIR unter Windows) – die Datei ist geschrieben
  } finally {
    if (dirFd !== undefined) fs.closeSync(dirFd);
  }
}

function writeJson(file, data) {
  writeDurable(file, `${JSON.stringify(data, null, 2)}\n`);
}

/** Relativer POSIX-Pfad innerhalb des Projekts – sonst null (absolut, `..`, Laufwerk) */
function safeRel(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const norm = path.posix.normalize(rel.replaceAll('\\', '/'));
  if (norm === '.' || norm === '..' || norm.startsWith('../') || norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return null;
  return norm.replace(/\/+$/, '');
}

/** macOS und Windows unterscheiden Groß-/Kleinschreibung in Pfaden meist nicht: `Data/` ist dort `data/` */
const fold = (p) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);
const within = (p, dir) => fold(p) === fold(dir) || fold(p).startsWith(fold(dir.endsWith(path.sep) ? dir : dir + path.sep));

/** Echter Pfad (Verknüpfungen aufgelöst), auch wenn das Ziel noch nicht existiert: ab dem nächsten vorhandenen Vorfahren */
function realPath(abs) {
  const rest = [];
  for (let dir = abs; ; ) {
    try {
      return path.join(fs.realpathSync(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return abs;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

/**
 * Was der Wächter nie anfasst: Daten, `.env`, Git – egal, was in Übergabe oder Nebenordner steht. Auch keine Ordner,
 * die so etwas enthalten, und nichts, was über eine Verknüpfung dort landet (im Datenordner, in `.git`, auf einer
 * `.env` – auch über eine Verknüpfung auf den Projektordner selbst). Groß-/Kleinschreibung zählt hier bewusst nie
 * (lieber eine Datei zu wenig tauschen als die Datenbank verschieben).
 */
function guardFor(root, env) {
  const data = dataDir(root, env);
  const realData = realPath(data);
  const realRoot = realPath(root);
  const blocked = ['data', '.git'];
  const relData = path.relative(root, data).split(path.sep).join('/');
  if (relData && !relData.startsWith('..') && !path.isAbsolute(relData)) blocked.push(relData.toLowerCase());
  /** Gesperrt nach dem Namen (relativer POSIX-Pfad im Projekt) */
  const byName = (rel) => {
    const lower = rel.toLowerCase();
    if (/^\.env(\..*)?$/.test(lower.split('/')[0])) return true;
    return blocked.some((b) => lower === b || lower.startsWith(`${b}/`) || b.startsWith(`${lower}/`));
  };
  return (rel) => {
    if (byName(rel)) return true;
    const real = realPath(path.join(root, rel));
    if (within(real, realData) || within(realData, real)) return true;
    // Über Verknüpfungen aufgelöst noch einmal nach dem Namen prüfen – der Projektordner selbst ist nie eine Programmdatei
    if (!within(real, realRoot)) return false;
    const realRel = path.relative(realRoot, real).split(path.sep).join('/');
    return !realRel || realRel.startsWith('..') || byName(realRel);
  };
}

/**
 * Der Nebenordner einer Update-Übergabe muss `data/updates/<version>/<Wurzel>` sein – auch nach dem Auflösen von
 * Verknüpfungen. Sonst null: Dann wird nichts getauscht (eine untergeschobene Übergabe holt keine fremden Dateien herein).
 */
function stagedDirOf(root, env, handover) {
  const work = workDirOf(root, env, handover);
  if (!work || path.basename(work) !== handover.version) return null;
  const staged = path.resolve(handover.staged);
  const realUpdates = realPath(path.resolve(updatesDir(root, env)));
  const realStaged = realPath(staged);
  if (fold(path.dirname(path.dirname(realStaged))) !== fold(realUpdates) || path.basename(path.dirname(realStaged)) !== handover.version) return null;
  return staged;
}

/** Datei oder Verknüpfung – Ordner werden nie als Ganzes verschoben (außer node_modules) */
const fileLike = (stat) => Boolean(stat && (stat.isFile() || stat.isSymbolicLink()));

/**
 * Ohne diese beiden startet `npm start` nicht mehr – und niemand könnte einen unterbrochenen Tausch zurückdrehen. Sie
 * werden deshalb nie weggeräumt, sondern ganz am Ende in einem Zug ersetzt.
 */
const VITAL = ['package.json', 'server/launcher.mjs'];
const vitalFile = (root, rel) => VITAL.includes(rel) && Boolean(exists(path.join(root, rel))?.isFile());

/** Kopie, die erst fertig ihren Namen bekommt */
function copyWhole(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, `${to}.teil`);
  fs.renameSync(`${to}.teil`, to);
}

const inModules = (rel) => rel.split('/').includes('node_modules');

/** Gehört dem Nutzer, sobald es sie gibt: eigene Regeln (z. B. „secrets/“) bleiben, die mitgelieferte kommt nur, wenn keine da ist */
const ownedOnceThere = (rel) => rel === '.gitignore';

/** SHA-256 einer Datei – oder null, wenn es keine lesbare Datei ist */
function hashFile(file) {
  try {
    if (!exists(file)?.isFile()) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

/** Verschieben; über Laufwerksgrenzen kopieren. Unter Windows kurz nachfassen, wenn ein Virenscanner die Datei hält. */
function move(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (err.code === 'EXDEV') {
        // Erst daneben fertig kopieren, dann einsetzen: Bricht das Kopieren ab (Laufwerk voll), zählt die halbe Kopie nie
        const part = `${to}.teil`;
        try {
          fs.rmSync(part, { recursive: true, force: true, maxRetries: 3 });
          fs.cpSync(from, part, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
          fs.renameSync(part, to);
        } catch (copyErr) {
          fs.rmSync(part, { recursive: true, force: true, maxRetries: 3 });
          throw copyErr;
        }
        fs.rmSync(from, { recursive: true, force: true, maxRetries: 3 });
        return;
      }
      if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * (attempt + 1));
    }
  }
}

const remove = (file) => fs.rmSync(file, { recursive: true, force: true, maxRetries: 3 });

/** Leer gewordene Ordner über `rel` wegräumen (bis zum Projektordner) */
function pruneEmptyDirs(root, rel) {
  for (let dir = path.posix.dirname(rel); dir && dir !== '.'; dir = path.posix.dirname(dir)) {
    const abs = path.join(root, dir);
    try {
      if (fs.readdirSync(abs).length) return;
      fs.rmdirSync(abs);
    } catch {
      return;
    }
  }
}

/** Alle Dateien eines Ordners (relativ, POSIX); `node_modules`-Ordner werden nur als Ganzes gemeldet */
function listTree(dir) {
  const files = [];
  const modules = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory() && entry.name === 'node_modules') modules.push(child);
      else if (entry.isDirectory()) walk(child);
      else files.push(child);
    }
  };
  walk('');
  return { files, modules };
}

/** Gleiche Datei, gleicher Inhalt? (Kopien von .env oder eigenen Extensions im Nebenordner) */
function sameContent(a, b) {
  const sa = exists(a);
  const sb = exists(b);
  if (!sa?.isFile() || !sb?.isFile() || sa.size !== sb.size) return false;
  return fs.readFileSync(a).equals(fs.readFileSync(b));
}

const previousDir = (root, env) => path.join(updatesDir(root, env), 'previous');

/** Was der letzte Tausch aufgezeichnet hat – oder null */
export function readSwapRecord(root, env = process.env) {
  const record = readJson(path.join(previousDir(root, env), RECORD));
  return record && typeof record.version === 'string' && Array.isArray(record.moved) && Array.isArray(record.installed) ? record : null;
}

/** Ordner der Extensions im Programm (wie im Release-Paket) */
const EXTENSIONS = 'extensions';
/** Was bei einer eigenen Extension im Weg zu tun ist (gleicher Satz wie in der Meldung des Servers) */
const RENAME_HINT = 'Bitte gib deiner Extension einen anderen Namen (Ordner und Name in der Extension) und versuche es dann noch einmal.';

/**
 * Bringt die neue Version eine Extension mit, deren Ordner hier schon als eigene Extension liegt (keine ihrer
 * Dateien gehört zu den Programmdateien der laufenden Version), würde der Tausch eigene Dateien überschreiben oder
 * fremde dazumischen. Dann wird nicht getauscht – der Fehler fällt in die Planung und ändert nichts. Unveränderte
 * Kopien (gleicher Inhalt) stören nicht. Die eigentliche Prüfung macht schon der Server vor dem Update; das hier
 * fängt den Fall ab, dass die Extension erst danach angelegt wurde (z. B. bei einer vorbereiteten Übergabe der CLI).
 */
function checkOwnExtensions(root, stagedFiles, oldFiles, staged, guard) {
  const shipped = new Set([...oldFiles].filter((rel) => rel.startsWith(`${EXTENSIONS}/`)).map((rel) => rel.split('/')[1]));
  const clashes = new Set();
  for (const rel of stagedFiles) {
    const parts = rel.split('/');
    if (parts[0] !== EXTENSIONS || parts.length < 3 || shipped.has(parts[1]) || guard(rel)) continue;
    if (!exists(path.join(root, EXTENSIONS, parts[1]))?.isDirectory()) continue;
    if (!sameContent(path.join(root, rel), path.join(staged, rel))) clashes.add(parts[1]);
  }
  if (!clashes.size) return;
  const names = [...clashes].sort();
  const err = new Error(`Eigene Extension im Weg: ${names.join(', ')}`);
  err.extensions = names;
  throw err;
}

/**
 * Tauscht die Programmdateien: `files` der laufenden Version nach `previous/` (vorher geleert), dann alles aus
 * `staged` an ihren Platz; `node_modules` als Ganzes. Dateien außerhalb von `files` bleiben liegen – außer der
 * Nebenordner bringt eine andere Fassung mit, dann wandert die bisherige mit nach `previous/`.
 */
export function swap(root, handover, env = process.env) {
  root = path.resolve(root);
  const staged = stagedDirOf(root, env, handover);
  if (!staged) throw new Error(`Nebenordner liegt nicht in ${path.join(updatesDir(root, env), String(handover.version))}: ${handover.staged}`);
  if (!fs.statSync(staged).isDirectory()) throw new Error(`Nebenordner fehlt: ${staged}`);
  const guard = guardFor(root, env);
  const previous = previousDir(root, env);

  // Erst planen, dann anfassen – Fehler hier ändern nichts
  const tree = listTree(staged);
  // Nur Dateien (keine Ordner) aus der Liste; was im Projektordner als Ordner dasteht, gilt als „im Weg“ (unten)
  const oldFiles = new Set(
    handover.files
      .map(safeRel)
      .filter((rel) => rel && !inModules(rel) && !guard(rel) && !ownedOnceThere(rel))
      .filter((rel) => {
        const stat = exists(path.join(root, rel));
        return !stat || fileLike(stat);
      }),
  );
  const moved = [...oldFiles].filter((rel) => exists(path.join(root, rel)));
  checkOwnExtensions(root, tree.files, oldFiles, staged, guard);
  const installed = [];
  for (const rel of tree.files) {
    if (guard(rel)) continue;
    const there = exists(path.join(root, rel));
    if (there && ownedOnceThere(rel)) continue;
    if (oldFiles.has(rel) || !there) installed.push(rel);
    else if (!fileLike(there)) throw new Error(`Im Weg: ${rel}`);
    else if (!sameContent(path.join(root, rel), path.join(staged, rel))) {
      moved.push(rel);
      installed.push(rel);
    }
  }
  // node_modules liegt neben jeder package.json des Programms (Workspaces) – auch alte ohne Gegenstück müssen weg.
  // Nur Programm-package.json zählen: Eigene Extensions (im Nebenordner nur als unveränderte Kopie) behalten ihr node_modules.
  const candidates = new Set(['node_modules']);
  for (const rel of [...oldFiles, ...installed]) {
    if (path.posix.basename(rel) === 'package.json') candidates.add(path.posix.join(path.posix.dirname(rel), 'node_modules'));
  }
  // Auch als Verknüpfung (z. B. auf ein anderes Laufwerk): Verschoben wird dann nur sie, nicht ihr Ziel
  const modulesOld = [...candidates].filter((rel) => {
    const stat = guard(rel) ? null : exists(path.join(root, rel));
    return Boolean(stat && (stat.isDirectory() || stat.isSymbolicLink()));
  });
  const modulesNew = tree.modules.filter((rel) => candidates.has(rel) && !guard(rel));

  // Neu angelegte Dateien, die danach dem Nutzer gehören (.gitignore): Inhalt merken – eine Rückkehr nimmt sie nur
  // wieder weg, solange sie unverändert sind
  const owned = {};
  for (const rel of installed) if (ownedOnceThere(rel)) owned[rel] = hashFile(path.join(staged, rel));
  const record = { version: handover.version, previousVersion: handover.previousVersion ?? null, state: 'swapping', moved, installed, modulesOld, modulesNew, owned };
  remove(previous);
  fs.mkdirSync(previous, { recursive: true });
  writeJson(path.join(previous, RECORD), record);

  const vital = moved.filter((rel) => vitalFile(root, rel));
  for (const rel of vital) copyWhole(path.join(root, rel), path.join(previous, rel));
  for (const rel of moved) {
    if (vital.includes(rel)) continue;
    move(path.join(root, rel), path.join(previous, rel));
    pruneEmptyDirs(root, rel);
  }
  for (const rel of modulesOld) move(path.join(root, rel), path.join(previous, rel));
  for (const rel of installed) if (!vital.includes(rel)) move(path.join(staged, rel), path.join(root, rel));
  for (const rel of modulesNew) move(path.join(staged, rel), path.join(root, rel));
  for (const rel of vital) {
    if (installed.includes(rel)) move(path.join(staged, rel), path.join(root, rel));
    else remove(path.join(root, rel));
  }

  record.state = 'swapped';
  writeJson(path.join(previous, RECORD), record);
  writeDurable(path.join(previous, VERSION_FILE), String(handover.previousVersion ?? ''));
}

/**
 * Gegenstück zu `swap`, erster Teil: Dateien der neuen Version weg, die aus `previous/` zurück. `previous/` bleibt
 * liegen (samt Aufzeichnung), damit ein unterbrochener Rückfall erneut ansetzen kann. Beliebig oft wiederholbar:
 * Zurückgeholt wird nur, was in `previous/` liegt; was dort fehlt, wurde nie weggeräumt (oder ist schon zurück).
 */
export function restoreFiles(root, env = process.env) {
  root = path.resolve(root);
  const previous = previousDir(root, env);
  const raw = readSwapRecord(root, env);
  if (!raw) throw new Error('Es ist keine vorherige Version aufbewahrt.');
  // Auch die eigene Aufzeichnung nur innerhalb der Grenzen befolgen
  const guard = guardFor(root, env);
  const clean = (list) => (Array.isArray(list) ? list.map(safeRel).filter((rel) => rel && !guard(rel)) : []);
  const record = { installed: clean(raw.installed), moved: clean(raw.moved), modulesOld: clean(raw.modulesOld), modulesNew: clean(raw.modulesNew) };
  const kept = (rel) => exists(path.join(previous, rel)) !== null;
  const moved = new Set(record.moved);
  const modulesOld = new Set(record.modulesOld);
  const owned = raw.owned && typeof raw.owned === 'object' ? raw.owned : {};

  // Bleiben liegen, bis unten in einem Zug die alten an ihre Stelle kommen
  const vital = record.moved.filter((rel) => kept(rel) && vitalFile(root, rel));
  for (const rel of record.installed) {
    if ((moved.has(rel) && !kept(rel)) || vital.includes(rel)) continue;
    // Vom Update neu angelegt und seitdem geändert (oder ohne gemerkten Inhalt): gehört jetzt dem Nutzer, bleibt liegen
    if (ownedOnceThere(rel) && !moved.has(rel) && (typeof owned[rel] !== 'string' || hashFile(path.join(root, rel)) !== owned[rel])) continue;
    remove(path.join(root, rel));
    pruneEmptyDirs(root, rel);
  }
  for (const rel of record.modulesNew) {
    if (modulesOld.has(rel) && !kept(rel)) continue;
    remove(path.join(root, rel));
  }
  for (const rel of [...record.moved.filter((r) => !vital.includes(r)), ...modulesOld, ...vital]) {
    if (!kept(rel)) continue;
    if (!vital.includes(rel)) remove(path.join(root, rel));
    move(path.join(previous, rel), path.join(root, rel));
  }
}

/** Gegenstück zu `swap`: alte Dateien zurück, danach `previous/` löschen */
export function restorePrevious(root, env = process.env) {
  restoreFiles(root, env);
  remove(previousDir(root, env));
}

// ---------------------------------------------------------------------------------------------------------------
// Gesundheit

/** Größer ist keine Antwort von `/api/meta` */
const MAX_META_BYTES = 64 * 1024;

/**
 * Eine Anfrage: true bei 200 – mit `version` nur, wenn die Antwort genau diese Version nennt (`{ version }`). So
 * bestätigt kein anderer Prozess auf dem Port (etwa ein übrig gebliebener alter Server) die neue Version.
 */
function probe(url, timeoutMs, signal, version) {
  return new Promise((resolve) => {
    const req = http.get(url, { agent: false, timeout: timeoutMs, signal }, (res) => {
      if (res.statusCode !== 200 || version === undefined) {
        res.resume();
        return resolve(res.statusCode === 200);
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > MAX_META_BYTES) req.destroy();
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body)?.version === version);
        } catch {
          resolve(false);
        }
      });
      res.on('error', () => resolve(false));
      res.on('close', () => resolve(false)); // abgebrochen – zählt nicht (nach „end“ wirkungslos)
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/**
 * Fragt `GET <url>/api/meta`, bis 200 kommt (true) oder die Zeit um ist (false). Mit `version` zählt nur eine
 * Antwort, die genau diese Version nennt.
 */
export async function waitHealthy(url, timeoutMs, { signal, intervalMs = 250, version } = {}) {
  const target = `${url.replace(/\/+$/, '')}/api/meta`;
  const end = Date.now() + timeoutMs;
  while (!signal?.aborted) {
    const left = end - Date.now();
    if (left <= 0) return false;
    if (await probe(target, Math.min(left, 5_000), signal, version)) return true;
    const pause = Math.min(intervalMs, end - Date.now());
    if (pause > 0) await sleep(pause, undefined, { signal }).catch(() => {});
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Hauptschleife

/** Exit-Code eines beendeten Kindes; durch ein Signal beendet → 128 + Signalnummer (wie die Shell) */
function exitCode({ code, signal }) {
  if (code !== null && code !== undefined) return code;
  return signal ? 128 + (os.constants.signals[signal] ?? 0) : 1;
}

function readHandover(file) {
  if (!fs.existsSync(file)) return { handover: null, problem: null };
  const data = readJson(file);
  if (!data || typeof data !== 'object') return { handover: null, problem: 'nicht lesbar' };
  const version = typeof data.version === 'string' ? data.version : null;
  if (!version || !['update', 'rollback'].includes(data.mode)) return { handover: null, problem: 'unvollständig', version };
  if (data.mode === 'update' && (typeof data.staged !== 'string' || !path.isAbsolute(data.staged) || !Array.isArray(data.files))) {
    return { handover: null, problem: 'unvollständig', version };
  }
  return {
    handover: {
      mode: data.mode,
      version,
      staged: data.staged,
      backup: typeof data.backup === 'string' && data.backup ? data.backup : undefined,
      files: Array.isArray(data.files) ? data.files : [],
      previousVersion: typeof data.previousVersion === 'string' ? data.previousVersion : undefined,
      // Von der CLI vorbereitet (Server lief nicht): beim Start einsetzen statt verwerfen
      prepared: data.prepared === true ? true : undefined,
      // Fortschritt des Wächters (Rückfall/Rückkehr), damit er nach einer Unterbrechung weitermachen kann
      launcher: data.launcher && typeof data.launcher === 'object' ? data.launcher : undefined,
    },
    problem: null,
  };
}

/**
 * Nebenordner einer Update-Übergabe (`data/updates/<version>/`, darin `staged`) – nur, wenn er wirklich direkt in
 * `data/updates/` liegt und keiner der Ordner ist, die dort bleiben müssen. Sonst null.
 */
function workDirOf(root, env, handover) {
  if (handover.mode !== 'update' || typeof handover.staged !== 'string' || !path.isAbsolute(handover.staged)) return null;
  const updates = path.resolve(updatesDir(root, env));
  const work = path.dirname(path.resolve(handover.staged));
  if (fold(path.dirname(work)) !== fold(updates) || ['previous', 'trial'].includes(path.basename(work).toLowerCase())) return null;
  return work;
}

/**
 * Startet den Server und wacht über ihn. Löst mit dem Exit-Code auf, mit dem der Wächter enden soll.
 * Alle Optionen sind für Tests; ohne sie gilt der Produktivbetrieb.
 */
export async function run(opts = {}) {
  const root = path.resolve(opts.root ?? DEFAULT_ROOT);
  const cwd = opts.cwd ?? path.join(root, 'server');
  const [command, args] = opts.command ?? [process.execPath, ['--import', 'tsx', 'src/index.ts']];
  const [restoreCommand, restoreArgs] = opts.restoreCommand ?? [process.execPath, ['--import', 'tsx', 'src/cli.ts', 'restore']];
  const [backupCommand, backupArgs] = opts.backupCommand ?? [process.execPath, ['--import', 'tsx', 'src/cli.ts', 'backup', '--update']];
  const env = opts.env ?? process.env;
  const healthTimeoutMs = opts.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
  const probationMs = opts.probationMs ?? PROBATION_MS;
  const restoreTimeoutMs = opts.restoreTimeoutMs ?? RESTORE_TIMEOUT_MS;
  const stdio = opts.stdio ?? 'inherit';
  const say = opts.log ?? ((line, isError) => (isError ? console.error : console.log)(`[Wächter] ${line}`));
  const childEnv = { ...env, NODE_ENV: 'production', ELYSIUM_LAUNCHER: '1', ELYSIUM_LAUNCHER_VERSION: String(LAUNCHER_VERSION) };
  const handoverFile = () => path.join(updatesDir(root, env), 'handover.json');
  // Der Wächter, wie er geladen wurde – hat ein Update die Datei ersetzt, übernimmt beim nächsten Neustart der neue
  const launcherFile = opts.launcherFile ?? fileURLToPath(import.meta.url);
  const loadedHash = hashFile(launcherFile);
  const [handOffCommand, handOffArgs] = opts.handOffCommand ?? [process.execPath, [launcherFile, '--after-restart']];
  const resultFile = () => path.join(updatesDir(root, env), 'result.json');

  /** Laufender Prozess als { proc, done, exited } */
  let current = null;
  let stopping = null;

  const launch = (cmd, cmdArgs, { cwd: dir = cwd, env: childVars = childEnv } = {}) => {
    const proc = spawn(cmd, cmdArgs, { cwd: dir, env: childVars, stdio });
    const child = { proc, exited: false, done: null };
    child.done = new Promise((resolve) => {
      proc.once('exit', (code, signal) => resolve({ code, signal }));
      proc.once('error', (err) => {
        if (proc.pid !== undefined) return; // Fehler beim Senden eines Signals – der Prozess läuft weiter
        say(`Konnte nicht starten: ${err.message}`, true);
        resolve({ code: 1, signal: null });
      });
    }).then((exit) => {
      child.exited = true;
      return exit;
    });
    return child;
  };
  const start = () => {
    say('Starte Elysium CMS …');
    current = launch(command, args);
    return current;
  };
  /** Steht für „nichts läuft mehr“, wenn der Wächter mitten im Update beendet werden soll */
  const finished = () => ({ proc: null, exited: true, done: Promise.resolve({ code: 0, signal: null }) });

  const stopChild = async (child) => {
    if (child.exited) return;
    child.proc.kill('SIGTERM');
    const hard = setTimeout(() => child.proc.kill('SIGKILL'), STOP_GRACE_MS);
    await child.done;
    clearTimeout(hard);
  };

  const onSignal = (signal) => {
    if (!stopping) say('Beende Elysium CMS …');
    stopping ??= signal;
    if (current && !current.exited) current.proc.kill(signal);
  };
  const onSigint = () => onSignal('SIGINT');
  const onSigterm = () => onSignal('SIGTERM');
  const onAbort = () => onSignal('SIGTERM');
  if (opts.signal) {
    if (opts.signal.aborted) stopping = 'SIGTERM';
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  } else {
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
  }

  /** Schreiben, ohne dass ein Fehler dabei (Laufwerk voll, Rechte) eine laufende Website beendet */
  const tryWrite = (file, data) => {
    try {
      writeJson(file, data);
      return true;
    } catch (err) {
      say(`${path.basename(file)} ließ sich nicht schreiben: ${err.message}`, true);
      return false;
    }
  };
  const writeResult = (result) => tryWrite(resultFile(), { ...result, at: new Date().toISOString() });
  const dropHandover = () => remove(handoverFile());
  /** Fortschritt in der Übergabe festhalten – ab hier setzt ein neuer Start nach einer Unterbrechung wieder an */
  const saveHandover = (handover) => tryWrite(handoverFile(), handover);

  /**
   * Läuft das Kind und antwortet es – als `version`? Endet es vorher, ist die Antwort sofort nein. Die Version zählt,
   * damit ein anderer Prozess auf dem Port (etwa ein übrig gebliebener alter Server) nichts bestätigt.
   */
  const healthy = async (child, version) => {
    const ac = new AbortController();
    const ok = await Promise.race([waitHealthy(serverUrl(root, env), healthTimeoutMs, { signal: ac.signal, version }), child.done.then(() => false)]);
    ac.abort();
    return ok && !child.exited;
  };

  /** Probezeit: Läuft das Kind `probationMs` lang weiter? (false, sobald es sich beendet) */
  const survives = async (child) => {
    const ac = new AbortController();
    const ok = await Promise.race([
      child.done.then(() => false),
      sleep(probationMs, true, { signal: ac.signal }).catch(() => false),
    ]);
    ac.abort();
    return ok && !child.exited;
  };

  /** Sicherung zurückspielen: 'ok', 'failed' – oder 'timeout', wenn es länger als `restoreTimeoutMs` dauert */
  const restoreDatabase = async (backup) => {
    say(`Spiele Sicherung ${backup} zurück …`);
    const child = launch(restoreCommand, [...restoreArgs, backup, '--yes']);
    const ac = new AbortController();
    const outcome = await Promise.race([child.done, sleep(restoreTimeoutMs, 'timeout', { signal: ac.signal }).catch(() => null)]);
    ac.abort();
    if (outcome === 'timeout') {
      say(`Das Zurückspielen der Sicherung ${backup} dauert zu lange – breche ab.`, true);
      await stopChild(child);
      return 'timeout';
    }
    const { code, signal } = outcome;
    if (code === 0) return 'ok';
    say(`Sicherung ${backup} ließ sich nicht zurückspielen (${exitCode({ code, signal })}).`, true);
    return 'failed';
  };
  /**
   * Frische Sicherung für ein vorbereitetes Update. Zwischen dem Vorbereiten und diesem Start kann (ohne Wächter)
   * weitergearbeitet worden sein – ein Rückfall auf die ältere Sicherung verlöre das. Gibt ihren Namen zurück oder null.
   */
  const freshBackup = async () => {
    const dir = path.join(path.dirname(updatesDir(root, env)), 'backups');
    const names = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'backup.json'))) : []);
    const before = new Set(names());
    say('Lege eine frische Sicherung an …');
    const child = launch(backupCommand, backupArgs);
    current = child;
    const { code } = await child.done;
    if (code !== 0) return null;
    return names().filter((n) => !before.has(n)).sort().at(-1) ?? null;
  };
  /** Zusatz zur Meldung, wenn das Zurückspielen abgebrochen wurde */
  const TOO_SLOW = 'Das Zurückspielen der Sicherung hat zu lange gedauert und wurde abgebrochen.';

  /**
   * `previous/` wegräumen – darf nie den Start aufhalten. Lässt es sich nicht löschen (Rechte, gesperrte Datei), wird
   * es umbenannt (räumt der Server beim nächsten Start mit den übrigen Resten weg). Klappt auch das nicht, verschwindet
   * wenigstens die Aufzeichnung, damit niemand eine schon zurückgeholte Version für „aufbewahrt“ hält.
   */
  const discardPrevious = () => {
    const dir = previousDir(root, env);
    try {
      remove(dir);
      return;
    } catch (err) {
      say(`Die aufbewahrte Version ließ sich nicht löschen: ${err.message}`, true);
    }
    try {
      fs.renameSync(dir, path.join(path.dirname(dir), `previous-weg-${Date.now()}`));
      return;
    } catch (err) {
      say(`Die aufbewahrte Version ließ sich auch nicht beiseitelegen: ${err.message}`, true);
    }
    try {
      fs.rmSync(path.join(dir, RECORD), { force: true });
      fs.rmSync(path.join(dir, VERSION_FILE), { force: true });
    } catch (err) {
      say(`Die Aufzeichnung des Tauschs ließ sich nicht entfernen: ${err.message}`, true);
    }
  };

  /**
   * Zurück zur vorherigen Version, Datenbank (falls nötig) zurück, alte Version starten, Ergebnis festhalten.
   * Der Schritt steht vorher in der Übergabe; `previous/` und Übergabe verschwinden erst ganz am Ende – so setzt ein
   * neuer Start nach einer Unterbrechung genau hier wieder an (auch mit dem Zurückspielen der Datenbank).
   */
  const fallBack = async (handover, message, { database }) => {
    const step = { phase: 'fallback', message, database: Boolean(database && handover.backup), databaseRestored: false, ...handover.launcher };
    handover.launcher = step;
    saveHandover(handover);
    let text = step.message;
    const record = readSwapRecord(root, env);
    // Nur den eigenen Tausch zurückdrehen – nie eine ältere aufbewahrte Version
    const own = record && record.version === handover.version;
    let filesBack = true;
    try {
      if (own) restoreFiles(root, env);
    } catch (err) {
      filesBack = false;
      say(`Zurückstellen fehlgeschlagen: ${err.message}`, true);
      text += ' Die vorherige Version ließ sich nicht vollständig wiederherstellen.';
    }
    if (step.database && !step.databaseRestored) {
      const restored = await restoreDatabase(handover.backup);
      if (restored === 'ok') {
        step.databaseRestored = true;
        saveHandover(handover);
      } else {
        if (restored === 'timeout') text += ` ${TOO_SLOW}`;
        text += ` Die Sicherung „${handover.backup}“ muss von Hand zurückgespielt werden: npm run cli -- restore ${handover.backup}`;
      }
    }
    writeResult({ ok: false, version: handover.version, message: text });
    // Klappte das Zurückstellen nicht, bleibt die alte Version in previous/ liegen
    if (own && filesBack) discardPrevious();
    dropHandover();
    if (stopping) return finished();
    return start();
  };

  /**
   * Neue Version starten und bestätigen – oder zurückfallen. Bestätigt ist sie erst, wenn sie als diese Version
   * antwortet und danach die Probezeit durchläuft; beendet sie sich vorher, kommt die vorherige zurück (samt Datenbank).
   */
  const confirm = async (handover) => {
    const child = start();
    if (await healthy(child, handover.version)) {
      say(`Version ${handover.version} antwortet – Probezeit ${Math.round(probationMs / 1000)} Sekunden …`);
      if (await survives(child)) {
        say(`Version ${handover.version} läuft.`);
        writeResult({ ok: true, version: handover.version });
        dropHandover();
        return child;
      }
      if (stopping) return child; // Übergabe bleibt: Der nächste Start prüft erneut
      const exit = await child.done;
      say(`Version ${handover.version} hat sich kurz nach dem Start beendet (Code ${exitCode(exit)}) – stelle ${handover.previousVersion ?? 'die vorherige Version'} wieder her …`, true);
      return fallBack(handover, 'Die neue Version hat sich kurz nach dem Start wieder beendet.', { database: true });
    }
    // Wird der Wächter gerade beendet, bleibt die Übergabe liegen: Beim nächsten Start wird erneut geprüft
    if (stopping) return child;
    const exit = child.exited ? await child.done : null;
    say(`Version ${handover.version} startet nicht${exit ? ` (Code ${exitCode(exit)})` : ''} – stelle ${handover.previousVersion ?? 'die vorherige Version'} wieder her …`, true);
    await stopChild(child);
    const message = exit
      ? 'Die neue Version hat sich beim Start sofort wieder beendet.'
      : `Die neue Version hat nach ${Math.round(healthTimeoutMs / 1000)} Sekunden noch nicht geantwortet.`;
    return fallBack(handover, message, { database: true });
  };

  const update = async (handover) => {
    say(`Tausche Dateien: ${handover.previousVersion ?? '?'} → ${handover.version} …`);
    try {
      swap(root, handover, env);
    } catch (err) {
      say(`Tauschen fehlgeschlagen: ${err.message}`, true);
      // Eigene Extension im Weg: Die Planung hat nichts angefasst – das sagt die Meldung auch so
      const names = Array.isArray(err.extensions) ? err.extensions : [];
      const own = names.length ? ` Deine eigene Extension „${names.join('“, „')}“ hat denselben Ordnernamen wie eine Extension der neuen Version. ${RENAME_HINT} Es wurde nichts verändert.` : '';
      return fallBack(handover, `Die Dateien der neuen Version ließen sich nicht einsetzen.${own}`, { database: false });
    }
    if (stopping) return finished(); // Übergabe bleibt: Der nächste Start prüft die neue Version
    return confirm(handover);
  };

  /**
   * Läuft das Datenbankmodul der aufbewahrten Version noch? Es ist für die Node.js-Version von damals gebaut; nach einem
   * Wechsel startete die alte Version nicht mehr – und die laufende wäre da schon weg. Im Zweifel (Modul fehlt) ja.
   */
  const previousLoads = async () => {
    const dir = path.join(previousDir(root, env), 'node_modules', 'better-sqlite3');
    if (!exists(path.join(dir, 'package.json'))) return true;
    const child = launch(process.execPath, ['-e', 'new (require(process.argv[1]))(":memory:").close()', dir], { cwd: path.dirname(dir) });
    current = child;
    return exitCode(await child.done) === 0 || Boolean(stopping);
  };

  /** Von Hand gewünscht: zurück zur aufbewahrten Version. Fortschritt steht in der Übergabe (wie beim Rückfall). */
  const rollback = async (handover) => {
    const resumed = handover.launcher?.phase === 'rollback';
    const record = readSwapRecord(root, env);
    if (!record && !resumed) {
      say('Es ist keine vorherige Version aufbewahrt.', true);
      writeResult({ ok: false, version: handover.version, message: 'Die vorherige Version ist nicht mehr vorhanden. Es wurde nichts verändert.' });
      dropHandover();
      return stopping ? finished() : start();
    }
    if (!resumed && !(await previousLoads())) {
      say(`Version ${handover.version} passt nicht zu diesem Node.js (${process.version}) – es bleibt bei der laufenden.`, true);
      writeResult({ ok: false, version: handover.version, message: 'Die vorherige Version passt nicht mehr zur installierten Node.js-Version. Es wurde nichts verändert.' });
      dropHandover();
      return stopping ? finished() : start();
    }
    say(`Kehre zurück zu Version ${handover.version} …`);
    const step = { databaseRestored: false, ...handover.launcher, phase: 'rollback' };
    handover.launcher = step;
    saveHandover(handover);
    if (record) {
      try {
        restoreFiles(root, env);
      } catch (err) {
        say(`Zurückkehren fehlgeschlagen: ${err.message}`, true);
        writeResult({ ok: false, version: handover.version, message: 'Die vorherige Version ließ sich nicht vollständig wiederherstellen.' });
        dropHandover();
        return stopping ? finished() : start();
      }
    }
    if (handover.backup && !step.databaseRestored) {
      const restored = await restoreDatabase(handover.backup);
      if (restored === 'ok') {
        step.databaseRestored = true;
        saveHandover(handover);
      } else {
        // Alte Programmdateien liegen schon wieder da – sie laufen, aber auf dem neueren Stand der Inhalte
        writeResult({
          ok: false,
          version: handover.version,
          message: `Die Inhalte ließen sich nicht auf den Stand vor dem Update zurücksetzen.${restored === 'timeout' ? ` ${TOO_SLOW}` : ''} Bitte die Sicherung von Hand zurückspielen: npm run cli -- restore ${handover.backup}`,
        });
        discardPrevious();
        dropHandover();
        return stopping ? finished() : start();
      }
    }
    discardPrevious();
    // Übergabe bleibt: Der nächste Start prüft die zurückgeholte Version
    if (stopping) return finished();
    const child = start();
    const ok = await healthy(child, handover.version);
    say(ok ? `Version ${handover.version} läuft.` : `Version ${handover.version} startet nicht.`, !ok);
    writeResult(ok ? { ok: true, version: handover.version } : { ok: false, version: handover.version, message: 'Die vorherige Version startet nicht.' });
    dropHandover();
    return child;
  };

  /** Liegt ein anderer Wächter auf der Platte als der geladene? (unlesbar: nein – dann macht dieser weiter) */
  const launcherReplaced = () => {
    const now = hashFile(launcherFile);
    return Boolean(loadedHash && now && now !== loadedHash);
  };

  /**
   * An den neuen Wächter übergeben: als Kindprozess mit `--after-restart` (er liest die Übergabe wie nach Code 75).
   * Prozess und Kennung bleiben (wichtig für systemd und pm2), Signale reicht `onSignal` weiter.
   */
  const handOff = () => {
    say('Der Wächter wurde mit dem Update erneuert – der neue übernimmt …');
    current = launch(handOffCommand, handOffArgs, { cwd: process.cwd(), env });
    return current;
  };

  /** Server hat mit 75 um Neustart gebeten */
  const restart = async () => {
    const { handover, problem, version } = readHandover(handoverFile());
    if (!handover) {
      if (problem) {
        say(`Übergabe-Datei ${problem} – starte ohne Update neu.`, true);
        if (version) writeResult({ ok: false, version, message: 'Die Angaben zum Update waren unvollständig. Es wurde nichts verändert.' });
        dropHandover();
      } else say('Neustart …');
      return start();
    }
    return handover.mode === 'rollback' ? rollback(handover) : update(handover);
  };

  /** Nebenordner einer verworfenen Übergabe wegräumen (gibt sonst nie jemand frei); Fehler halten nichts auf */
  const dropStaged = (handover) => {
    const work = workDirOf(root, env, handover);
    if (!work) return;
    try {
      remove(work);
    } catch (err) {
      say(`Nebenordner ließ sich nicht wegräumen: ${err.message}`, true);
    }
  };

  /**
   * Beim Start: Liegt noch eine Übergabe, wurde der Wächter mitten in einem Update beendet – oder die CLI hat ein
   * Update vorbereitet (`prepared`), während der Server nicht lief.
   */
  const resume = async () => {
    const { handover } = readHandover(handoverFile());
    if (!handover) return start();
    if (handover.launcher?.phase === 'fallback') {
      say('Ein Zurückstellen wurde unterbrochen – setze es fort …', true);
      return fallBack(handover, handover.launcher.message ?? 'Das Update wurde unterbrochen.', { database: handover.launcher.database });
    }
    if (handover.mode === 'rollback') return rollback(handover);
    const record = readSwapRecord(root, env);
    if (handover.mode === 'update' && record?.version === handover.version) {
      if (record.state === 'swapping') {
        say('Ein Update wurde beim Tauschen unterbrochen – stelle die vorherige Version wieder her …', true);
        return fallBack(handover, 'Das Update wurde unterbrochen. Es wurde nichts verändert.', { database: false });
      }
      say(`Prüfe Version ${handover.version} nach einer Unterbrechung …`);
      return confirm(handover);
    }
    // Von der CLI vorbereitet und noch nicht getauscht (der eigene Tausch fehlt; eine ältere aufbewahrte Version
    // zählt nicht): jetzt einsetzen wie nach dem Neustart-Code – mit Prüfung und Rückfall
    const work = stagedDirOf(root, env, handover);
    if (handover.mode === 'update' && handover.prepared === true && work && fs.statSync(handover.staged, { throwIfNoEntry: false })?.isDirectory()) {
      say(`Setze die vorbereitete Version ${handover.version} ein …`);
      const backup = await freshBackup();
      if (stopping) return finished(); // Übergabe bleibt: Der nächste Start setzt neu an
      if (!backup) {
        say('Die Sicherung vor dem Update ist fehlgeschlagen – das Update wird nicht eingesetzt.', true);
        writeResult({ ok: false, version: handover.version, message: 'Die Sicherung vor dem Update ist fehlgeschlagen. Es wurde nichts verändert.' });
        dropStaged(handover);
        dropHandover();
        return start();
      }
      handover.backup = backup;
      saveHandover(handover);
      // Auch „Zurück zur vorherigen Version“ im Backend nimmt diese Sicherung
      const lastRun = path.join(updatesDir(root, env), 'last-run.json');
      const run = readJson(lastRun);
      if (run && run.version === handover.version) writeJson(lastRun, { ...run, backup });
      return update(handover);
    }
    say('Alte Übergabe-Datei gefunden – wird verworfen.');
    if (handover.mode === 'update') writeResult({ ok: false, version: handover.version, message: 'Das Update wurde unterbrochen. Es wurde nichts verändert.' });
    dropStaged(handover);
    dropHandover();
    return start();
  };

  try {
    let child = stopping ? finished() : opts.afterRestart ? await restart() : await resume();
    let handedOff = false;
    for (;;) {
      const exit = await child.done;
      // Nach der Übergabe an den neuen Wächter zählt nur noch sein Ergebnis
      if (handedOff) return exitCode(exit);
      if (stopping) return exit.code === RESTART_CODE ? 0 : exitCode(exit);
      if (exit.code === RESTART_CODE && launcherReplaced()) {
        child = handOff();
        handedOff = true;
        continue;
      }
      if (exit.code !== RESTART_CODE) {
        say(`Elysium CMS wurde beendet (Code ${exitCode(exit)}).`, exitCode(exit) !== 0);
        return exitCode(exit);
      }
      child = await restart();
    }
  } catch (err) {
    say(`Unerwarteter Fehler: ${err?.stack ?? err}`, true);
    if (current) await stopChild(current);
    return 1;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  }
}

/** Direkt aufgerufen (`node server/launcher.mjs`)? Verknüpfungen auflösen, sonst wird der Wächter nie aktiv. */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  // `--after-restart`: Ein älterer Wächter hat übergeben, der Server hat schon um den Neustart gebeten
  run({ afterRestart: process.argv.includes('--after-restart') }).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`[Wächter] ${err?.stack ?? err}`);
      process.exit(1);
    },
  );
}
