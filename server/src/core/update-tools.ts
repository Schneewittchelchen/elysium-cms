import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import { waitHealthy } from '../../launcher.mjs';
import { UpdateError } from './update-files';

/**
 * Werkzeuge für das Update: herunterladen, einrichten, zur Probe starten. Den Ablauf steuert `update-runner.ts`.
 */
/** Nur von hier lädt der Update-Ablauf herunter (außer mit NODE_ENV=test/development) */
export const DOWNLOAD_PREFIX = 'https://github.com/Schneewittchelchen/elysium-cms/releases/download/';
/** Größer ist kein Release-Paket – schützt den Speicherplatz vor einer fehlgeleiteten Antwort */
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;

export type TrialOptions = {
  /** Vorbereitete neue Version (vollständiger Baum inkl. node_modules) */
  staged: string;
  /** Datenordner des Probelaufs mit der Kopie der Datenbank */
  dataDir: string;
  extensionsDir: string;
  /** Vollständige Umgebung für den Server des Probelaufs (ohne PORT/HOST) */
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal: AbortSignal;
  log: FastifyBaseLogger;
};
/**
 * Ergebnis des Probelaufs. `navigationOk`: Die neue Version läuft und liest die Navigation aus der Kopie der
 * Datenbank – getrennt von den Extensions, damit eine heute schon kaputte Extension das Update nicht aufhält.
 * Fehlt die Angabe (z. B. bei einer Attrappe), gilt: Wer Extension-Fehler melden konnte, ist gestartet.
 */
export type TrialResult = { ok: boolean; navigationOk?: boolean; extensionErrors: { name: string; error: string }[] };

/** Liegt `p` in `dir` (oder ist es)? Pfade bereits aufgelöst. */
export function within(p: string, dir: string) {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Schreibt über eine Zwischendatei und sorgt dafür, dass der Inhalt auf der Platte ist, bevor er zählt (fsync der
 * Datei, dann Umbenennen, dann fsync des Ordners) – die Übergabe muss auch einen Stromausfall überstehen. Den Ordner
 * zu synchronisieren geht nicht überall (Windows): dann ohne.
 */
export function writeJson(file: string, data: unknown) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, `${JSON.stringify(data, null, 2)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  let dirFd: number | undefined;
  try {
    dirFd = fs.openSync(dir, 'r');
    fs.fsyncSync(dirFd);
  } catch {
    // Ordner lassen sich hier nicht synchronisieren (z. B. EPERM/EISDIR unter Windows) – die Datei selbst ist geschrieben
  } finally {
    if (dirFd !== undefined) fs.closeSync(dirFd);
  }
}

export const formatBytes = (n: number) =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;

/**
 * Erfüllt `version` die Angabe aus `engines.node`? Versteht die üblichen Formen (`>=22`, `^22.12 || >=24`, `~22.3`,
 * `22.x`, `>=20 <23`). Was sich nicht lesen lässt, hält das Update nicht auf (dann zählt nur der Probelauf).
 */
export function nodeSatisfies(range: string, version: string): boolean {
  const current = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!current || !range.trim()) return true;
  const v = [Number(current[1]), Number(current[2]), Number(current[3])];
  const cmp = (a: number[], b: number[]) => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
    return 0;
  };
  /** Ein Vergleich → Prüffunktion; null, wenn unbekannt */
  const comparator = (token: string): ((x: number[]) => boolean) | null => {
    if (token === '*' || token === 'x' || token === 'X') return () => true;
    const m = /^(>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/.exec(token);
    if (!m) return null;
    const op = m[1] ?? '';
    const num = (s: string | undefined) => (s === undefined || /^[xX*]$/.test(s) ? null : Number(s));
    const major = Number(m[2]);
    const minor = num(m[3]);
    const patch = minor === null ? null : num(m[4]);
    const low = [major, minor ?? 0, patch ?? 0];
    // Obere Grenze einer unvollständigen Angabe („22“ → bis unter 23, „22.3“ → bis unter 22.4)
    const nextPartial = minor === null ? [major + 1, 0, 0] : patch === null ? [major, minor + 1, 0] : null;
    switch (op) {
      case '>=':
        return (x) => cmp(x, low) >= 0;
      case '>':
        return nextPartial ? (x) => cmp(x, nextPartial) >= 0 : (x) => cmp(x, low) > 0;
      case '<':
        return (x) => cmp(x, low) < 0;
      case '<=':
        return nextPartial ? (x) => cmp(x, nextPartial) < 0 : (x) => cmp(x, low) <= 0;
      case '^': {
        const high = major > 0 ? [major + 1, 0, 0] : minor === null ? [1, 0, 0] : [0, minor + 1, 0];
        return (x) => cmp(x, low) >= 0 && cmp(x, high) < 0;
      }
      case '~': {
        const high = minor === null ? [major + 1, 0, 0] : [major, minor + 1, 0];
        return (x) => cmp(x, low) >= 0 && cmp(x, high) < 0;
      }
      default:
        return nextPartial ? (x) => cmp(x, low) >= 0 && cmp(x, nextPartial) < 0 : (x) => cmp(x, low) === 0;
    }
  };
  let anyUnknown = false;
  const fits = range.split('||').some((alternative) => {
    const tokens = alternative.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/).filter(Boolean);
    const checks = tokens.map(comparator);
    if (checks.some((c) => c === null)) {
      anyUnknown = true;
      return false;
    }
    return checks.every((c) => c!(v));
  });
  return fits || anyUnknown;
}

/** Größe aller Dateien unter `dir` (ohne Verknüpfungen und ohne `skip`) – asynchron, blockiert den Server nicht */
export async function treeSize(dir: string, skip: (full: string) => boolean): Promise<number> {
  let total = 0;
  const walk = async (d: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    const files: string[] = [];
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      if (skip(full)) continue;
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
    }
    const sizes = await Promise.all(files.map((f) => fs.promises.stat(f).then((s) => s.size, () => 0)));
    for (const size of sizes) total += size;
  };
  await walk(dir);
  return total;
}

const MAX_REDIRECTS = 5;

/**
 * Darf von dieser Adresse heruntergeladen werden? Geprüft wird die Adresse so, wie `fetch` sie aufruft – also nach
 * dem Auflösen von `..`/`%2e%2e` –, nicht der rohe Text. Nur https, ohne Benutzername/Passwort, ohne kodierte Zeichen
 * im Pfad (Release-Dateien heißen schlicht, `%2f` könnte ein Server sonst als `/` lesen). Mit `strict` (immer, außer
 * mit NODE_ENV=test oder development – siehe `AppConfig.updateTesting`) zusätzlich nur von den Releases auf GitHub.
 * Gibt die normalisierte Adresse zurück – oder null.
 */
export function allowedDownloadUrl(url: string, strict: boolean): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname.includes('%')) return null;
  if (strict && !(parsed.origin === new URL(DOWNLOAD_PREFIX).origin && parsed.href.startsWith(DOWNLOAD_PREFIX))) return null;
  return parsed;
}

/**
 * Standard-Download: Adresse geprüft (siehe `allowedDownloadUrl`), mit Zeit- und Größenlimit.
 *
 * Weiterleitungen: GitHub leitet Release-Dateien auf seinen Datei-Speicher um (z. B. objects.githubusercontent.com,
 * release-assets.githubusercontent.com). Die Beschränkung auf die Releases von Elysium CMS gilt deshalb für die
 * angefragte Adresse; Weiterleitungen werden von Hand verfolgt (höchstens 5) und müssen https bleiben. Dass der
 * Inhalt stimmt, sichern danach die Prüfsumme und das Manifest.
 */
export function defaultDownload(strict: boolean) {
  return async (url: string, file: string, signal: AbortSignal) => {
    let target = allowedDownloadUrl(url, strict);
    if (!target) throw new UpdateError('download', `Adresse nicht erlaubt: ${url}`);
    const abort = AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
    let res: Response;
    for (let hop = 0; ; hop++) {
      try {
        res = await fetch(target, { headers: { 'user-agent': 'elysium-cms' }, redirect: 'manual', signal: abort });
      } catch (err) {
        throw new UpdateError('download', `${target.href}: ${(err as Error).message}`);
      }
      if (res.status < 300 || res.status >= 400) break;
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      let next: URL | null = null;
      try {
        next = location ? new URL(location, target) : null;
      } catch {
        next = null;
      }
      if (!next || next.protocol !== 'https:' || hop >= MAX_REDIRECTS) throw new UpdateError('download', `${target.href}: Weiterleitung nicht erlaubt (${location ?? '–'})`);
      target = next;
    }
    if (!res.ok || !res.body) throw new UpdateError('download', `${url}: HTTP ${res.status}`);
    let bytes = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, done) {
        bytes += chunk.length;
        done(bytes > MAX_DOWNLOAD_BYTES ? new UpdateError('download', `${url}: zu groß`) : null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), limit, fs.createWriteStream(file));
    } catch (err) {
      if (err instanceof UpdateError) throw err;
      const code = (err as NodeJS.ErrnoException).code === 'ENOSPC' ? 'space' : 'download';
      throw new UpdateError(code, `${url}: ${(err as Error).message}`);
    }
  };
}

/** Letzte Zeilen einer Ausgabe – für das Server-Log, nie für die Oberfläche */
function tailOf(child: ChildProcess, max = 40) {
  const lines: string[] = [];
  const keep = (chunk: Buffer) => {
    lines.push(...chunk.toString('utf8').split(/\r?\n/).filter(Boolean));
    if (lines.length > max) lines.splice(0, lines.length - max);
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  return () => lines.join('\n');
}

/**
 * npm ohne Shell und mit festen Argumenten. Unter Windows ist npm eine `.cmd`-Datei, die Node nur über die Shell
 * startet (sonst EINVAL) – das ist hier unbedenklich, weil kein Argument von außen kommt.
 */
function npm(args: string[], cwd: string, signal: AbortSignal): Promise<void> {
  const windows = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    const child = spawn(windows ? 'npm.cmd' : 'npm', args, { cwd, shell: windows, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal, timeout: INSTALL_TIMEOUT_MS });
    const output = tailOf(child);
    child.once('error', (err) => reject(new UpdateError('install', `npm ${args.join(' ')}: ${err.message}\n${output()}`)));
    child.once('close', (code, sig) => {
      if (code === 0) resolve();
      else reject(new UpdateError('install', `npm ${args.join(' ')} endete mit ${code ?? sig}\n${output()}`));
    });
  });
}

export async function defaultInstall(dir: string, signal: AbortSignal, log: FastifyBaseLogger) {
  try {
    await npm(['ci', '--omit=dev', '--no-audit', '--no-fund'], dir, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    log.warn({ err }, 'Update: npm ci hat nicht geklappt – versuche npm install');
    await npm(['install', '--omit=dev', '--no-audit', '--no-fund'], dir, signal);
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

/** Beendet einen Kindprozess sicher: erst freundlich, nach 5 s hart */
async function stopProcess(child: ChildProcess, exited: Promise<void>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const gone = await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)]);
  if (gone) return;
  child.kill('SIGKILL');
  await Promise.race([exited, sleep(5_000)]);
}

/**
 * Standard-Probelauf: startet den Server des Nebenordners (`node --import tsx src/index.ts`) auf einem freien Port
 * und fragt `/api/meta`, `/api/delivery/navigation` und `/api/trial/health`. Der Prozess wird in jedem Fall beendet.
 * Die Navigation darf auch 401 liefern (Delivery-API nur mit Token) – es geht darum, dass sie ohne Fehler antwortet.
 */
export async function runTrialServer(opts: TrialOptions): Promise<TrialResult> {
  const failed: TrialResult = { ok: false, navigationOk: false, extensionErrors: [] };
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: path.join(opts.staged, 'server'),
    env: { ...opts.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const output = tailOf(child);
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  opts.signal.addEventListener('abort', onAbort, { once: true });
  try {
    const up = await Promise.race([waitHealthy(base, opts.timeoutMs, { signal: ac.signal }), exited.then(() => false)]);
    if (!up || child.exitCode !== null) {
      opts.log.error({ output: output() }, 'Probelauf: Die neue Version startet nicht');
      return failed;
    }
    const get = (url: string) => fetch(`${base}${url}`, { signal: AbortSignal.any([ac.signal, AbortSignal.timeout(15_000)]) });
    const nav = await get('/api/delivery/navigation');
    if (nav.status >= 500) {
      opts.log.error({ status: nav.status, body: (await nav.text()).slice(0, 500), output: output() }, 'Probelauf: Die Navigation antwortet mit einem Fehler');
      return failed;
    }
    const res = await get('/api/trial/health');
    if (!res.ok) {
      opts.log.error({ status: res.status, output: output() }, 'Probelauf: Gesundheitsprüfung antwortet nicht');
      return failed;
    }
    const body = (await res.json()) as Partial<TrialResult>;
    const extensionErrors = (Array.isArray(body.extensionErrors) ? body.extensionErrors : [])
      .filter((e): e is { name: string; error: string } => !!e && typeof e.name === 'string' && typeof e.error === 'string')
      .map((e) => ({ name: e.name.slice(0, 60), error: e.error.slice(0, 300) }));
    if (body.ok !== true) opts.log.error({ extensionErrors, output: output() }, 'Probelauf: Die neue Version ist nicht gesund');
    return { ok: body.ok === true, navigationOk: body.navigationOk === true, extensionErrors };
  } catch (err) {
    opts.log.error({ err, output: output() }, 'Probelauf fehlgeschlagen');
    return failed;
  } finally {
    ac.abort();
    opts.signal.removeEventListener('abort', onAbort);
    await stopProcess(child, exited);
  }
}

/** Verknüpfung (oder unter Windows Junction) entfernen – nie das Ziel */
export function unlinkQuietly(link: string, log: FastifyBaseLogger) {
  if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  try {
    fs.unlinkSync(link);
  } catch {
    try {
      fs.rmdirSync(link); // Junction unter Windows
    } catch (err) {
      log.error({ err, link }, 'Update: Verknüpfung ließ sich nicht entfernen');
    }
  }
}
