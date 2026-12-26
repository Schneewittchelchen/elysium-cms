import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

/**
 * Zugang zur KI – mehrere Wege, nach außen dieselbe Funktion (Anweisung + Eingabe + Antwortformat → JSON):
 *  - Claude Code (Standard) oder Codex: das auf diesem Rechner installierte und angemeldete Programm – kein Schlüssel nötig
 *  - Anthropic-API, OpenAI, Google Gemini: mit einem API-Schlüssel aus den Einstellungen (Abrechnung nach Verbrauch)
 *  - jeder andere Anbieter mit OpenAI-kompatibler Schnittstelle (Mistral, OpenRouter, Ollama …): Adresse + Modellname
 */

export const MODELS = [
  { value: 'claude-opus-5-5', label: 'Claude Opus 5.5 – beste Texte' },
  { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 – schneller und günstiger' },
  { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 – am schnellsten' },
];
export const DEFAULT_MODEL = 'claude-opus-5-5';
/** Lehnt eines dieser Modelle eine Anfrage ab, wiederholt die API sie selbst auf einem Ersatzmodell */
const WITH_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

export type Json = Record<string, unknown>;

const SETTINGS_PATH = '„Einstellungen → KI“';

export type Access =
  | { kind: 'api' | 'openai' | 'gemini' | 'compatible' }
  | { kind: 'claude-code' | 'codex'; bin: string }
  | { kind: null; reason: string };

/**
 * Welcher Zugang zur KI gilt. Die Einstellung „Zugang zur KI“ legt ihn fest; ohne Auswahl entscheidet, was da ist:
 * ein Schlüssel wählt die Anthropic-API, sonst das lokale Claude Code. Fehlt dem gewählten Zugang etwas, wird nicht
 * still ein anderer genommen – `reason` sagt, was zu tun ist.
 * `hasKey`: Gibt es einen Schlüssel für den gewählten Anbieter (ohne Auswahl: für Anthropic)?
 */
export function chooseAccess(opts: {
  via?: string | null;
  hasKey: boolean;
  findBin: () => string | null;
  findCodex?: () => string | null;
  /** Modellname bei OpenAI, Gemini und anderen Anbietern */
  modelName?: string;
  /** Adresse der Schnittstelle bei „Anderer Anbieter“ */
  baseUrl?: string;
  /** Läuft Elysium in einem Container (Docker)? Ein auf dem Rechner installiertes Programm ist dort nicht zu sehen. */
  inContainer?: boolean;
}): Access {
  const no = (reason: string): Access => ({ kind: null, reason: `${reason} Das geht unter ${SETTINGS_PATH}.` });
  const via = opts.via ?? '';
  if (via === 'api') return opts.hasKey ? { kind: 'api' } : no('Als Zugang zur KI ist „Claude von Anthropic“ gewählt, aber es ist kein API-Schlüssel eingetragen. Trage ihn ein – oder wähle einen anderen Zugang.');
  if (via === 'openai' || via === 'gemini') {
    const name = via === 'openai' ? 'OpenAI' : 'Google Gemini';
    if (!opts.hasKey) return no(`Als Zugang zur KI ist „${name}“ gewählt, aber es ist kein API-Schlüssel eingetragen. Trage ihn ein – oder wähle einen anderen Zugang.`);
    if (!opts.modelName?.trim()) return no(`Für „${name}“ fehlt noch der Name des Modells. Trage ihn ein.`);
    return { kind: via };
  }
  if (via === 'compatible') {
    if (!/^https?:\/\/[^\s]+$/i.test(opts.baseUrl?.trim() ?? '')) return no('Für „Anderer Anbieter“ fehlt die Adresse der Schnittstelle (beginnt mit https:// oder http://). Trage sie ein.');
    const problem = baseUrlProblem(opts.baseUrl ?? '');
    if (problem) return no(problem);
    if (!opts.modelName?.trim()) return no('Für „Anderer Anbieter“ fehlt noch der Name des Modells. Trage ihn ein.');
    return { kind: 'compatible' };
  }
  // Im Container hilft „installieren und anmelden“ nicht: Ein Programm auf dem Rechner ist dort nicht zu sehen
  const inDocker = (name: string) => `${name} ist in Docker nicht verfügbar – bitte einen Anbieter mit API-Schlüssel wählen und den Schlüssel eintragen.`;
  if (via === 'codex') {
    const bin = opts.findCodex?.() ?? null;
    if (bin) return { kind: 'codex', bin };
    return no(opts.inContainer ? inDocker('Codex') : 'Als Zugang zur KI ist „Codex“ gewählt, aber auf diesem Server wurde es nicht gefunden. Installiere es und melde dich an (im Terminal „codex“ starten) – oder wähle einen anderen Zugang.');
  }
  if (via !== 'claude-code' && opts.hasKey) return { kind: 'api' };
  const bin = opts.findBin();
  if (bin) return { kind: 'claude-code', bin };
  if (via === 'claude-code' && opts.inContainer) return no(inDocker('Claude Code'));
  if (via === 'claude-code') return no('Als Zugang zur KI ist „Claude Code“ gewählt, aber auf diesem Server wurde es nicht gefunden. Installiere es und melde dich an (im Terminal „claude“ starten) – oder wähle einen anderen Zugang.');
  // Ohne Auswahl zählt, was auf dem Server da ist – auch Codex
  const codex = opts.findCodex?.() ?? null;
  if (codex) return { kind: 'codex', bin: codex };
  if (opts.inContainer) return no('Es ist noch kein Zugang zur KI eingerichtet: Wähle einen Anbieter und trage seinen API-Schlüssel ein (Claude Code und Codex sind in Docker nicht verfügbar).');
  return no('Es ist noch kein Zugang zur KI eingerichtet: Wähle einen Anbieter und trage seinen API-Schlüssel ein – oder installiere auf dem Server Claude Code oder Codex.');
}

/**
 * Läuft dieser Prozess in einem Container? Das Image von Elysium setzt ELYSIUM_DOCKER=1; sonst verraten es
 * /.dockerenv (Docker), /run/.containerenv (Podman) oder die Kontrollgruppen von Prozess 1.
 * Dateizugriffe und Umgebung sind für Tests austauschbar.
 */
export function detectContainer(
  opts: { env?: Record<string, string | undefined>; exists?: (file: string) => boolean; read?: (file: string) => string } = {},
): boolean {
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? ((file: string) => fs.existsSync(file));
  const read =
    opts.read ??
    ((file: string) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return '';
      }
    });
  if (env.ELYSIUM_DOCKER === '1') return true;
  if (exists('/.dockerenv') || exists('/run/.containerenv')) return true;
  return /docker|containerd|kubepods|libpod/i.test(read('/proc/1/cgroup'));
}
let containerCache: boolean | null = null;
/** Ergebnis von `detectContainer` – ändert sich zur Laufzeit nicht */
export const inContainer = (): boolean => (containerCache ??= detectContainer());

/**
 * Was an der Adresse eines Anbieters nicht stimmt – oder null. Erlaubt ist nur Schema, Rechner und Pfad: Mit „?“
 * oder „#“ würde der angehängte Teil („/chat/completions“) zur Abfrage und die Adresse zeigte auf einen beliebigen
 * Pfad des Ziels.
 */
function baseUrlProblem(raw: string): string | null {
  const text = raw.trim();
  if (text.includes('?')) return 'Die Adresse der Schnittstelle darf kein „?“ enthalten – bitte nur die Adresse bis zum Pfad eintragen, z. B. https://api.mistral.ai/v1.';
  if (text.includes('#')) return 'Die Adresse der Schnittstelle darf kein „#“ enthalten – bitte nur die Adresse bis zum Pfad eintragen, z. B. https://api.mistral.ai/v1.';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return 'Die Adresse der Schnittstelle ist keine gültige Adresse (beginnt mit https:// oder http://).';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Die Adresse der Schnittstelle beginnt mit https:// oder http://.';
  if (url.username || url.password) return 'Die Adresse der Schnittstelle darf keinen Benutzernamen und kein Passwort enthalten – der Schlüssel gehört in das Feld „API-Schlüssel“.';
  return null;
}

/**
 * Vollständige Adresse eines Endpunkts unterhalb der Schnittstelle: `apiUrl('https://host/v1', 'models')` →
 * https://host/v1/models. Der Pfad wird immer angehängt (nie ersetzt oder in eine Abfrage geschoben).
 */
export function apiUrl(base: string, endpoint: string): string {
  const problem = baseUrlProblem(base);
  if (problem) throw new GenerateError(`${problem} Das geht unter ${SETTINGS_PATH}.`);
  const url = new URL(base.trim());
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return new URL(endpoint, url).toString();
}

/** Fehler mit einer Meldung, die der Redakteur lesen soll */
export class GenerateError extends Error {}

export interface ModelRequestInput {
  /** Modell-ID; leer = Standard des Zugangs */
  model: string;
  system: string;
  user: string;
  schema: Json;
}
/** Schickt die Anfrage ab – austauschbar, damit Tests ohne Netz auskommen */
export type ModelRequest = (input: ModelRequestInput) => Promise<{ stopReason: string | null; text: string }>;

// ---------------------------------------------------------------- Zugang 1: Claude Code auf diesem Rechner

const CLI_MODELS: Record<string, string> = { 'claude-opus-5-5': 'opus', 'claude-sonnet-5-5': 'sonnet', 'claude-haiku-5-5': 'haiku' };
const CLI_TIMEOUT_MS = 10 * 60_000;
const CLI_MAX_OUTPUT = 5 * 1024 * 1024;

const cliLookup = new Map<string, { at: number; bin: string | null }>();

/**
 * Ziel eines npm-Starters unter Windows (claude.cmd, codex.cmd): npm legt eine kleine Batch-Datei an, die Node mit dem
 * eigentlichen Skript aufruft („%dp0%\node_modules\…\cli.js“ %*). Batch-Dateien lassen sich nur über cmd.exe starten –
 * und dort ließe sich unser Text (Anweisungen mit Zeilenumbrüchen, Anführungszeichen, &, %) nicht sicher übergeben.
 * Deshalb wird das Ziel gelesen und direkt gestartet. null, wenn es sich nicht erkennen lässt.
 */
function shimTarget(file: string): string | null {
  try {
    const text = fs.readFileSync(file, 'utf8').slice(0, 20_000);
    const m = /"%~?dp0%?\\([^"%]+\.(?:cjs|mjs|js|exe))"\s+%\*/i.exec(text);
    if (!m) return null;
    const parts = m[1]!.split(/[\\/]+/).filter(Boolean);
    if (parts.some((p) => p === '..')) return null;
    const target = path.join(path.dirname(file), ...parts);
    return fs.statSync(target).isFile() ? target : null;
  } catch {
    return null;
  }
}

/**
 * Sucht ein Programm (`claude`, `codex`). Der Pfad kommt nur vom Betreiber des Servers (PATH, übliche Installationsorte
 * oder die Umgebungsvariable) – bewusst nicht aus den Einstellungen im Backend, damit sich darüber kein beliebiges
 * Programm starten lässt. Unter Windows zählen die Endungen aus PATHEXT, soweit sie sich ohne Shell starten lassen:
 * .exe direkt, .cmd nur als npm-Starter mit erkennbarem Ziel; dazu %APPDATA%\npm und zuletzt `where`.
 */
export function findProgram(
  name: string,
  envVar: string,
  opts: {
    platform?: NodeJS.Platform;
    env?: Record<string, string | undefined>;
    home?: string;
    /** Für Tests: statt where.exe aufzurufen */
    where?: (file: string, args: string[]) => string;
  } = {},
): string | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const windows = platform === 'win32';
  const searchPath = env.PATH ?? env.Path ?? '';
  const dirs = (
    windows
      ? [...searchPath.split(';'), env.APPDATA ? path.join(env.APPDATA, 'npm') : '', path.join(home, '.local', 'bin'), env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', name) : '']
      : [...searchPath.split(':'), '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin'), path.join(home, `.${name}`, 'local'), path.join(home, '.npm-global', 'bin')]
  )
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    // Relative Einträge (z. B. „.“) zeigen auf den Ordner, in dem der Server gerade läuft – dort wird nicht gesucht
    .filter((d) => d && (windows ? path.win32.isAbsolute(d) : path.isAbsolute(d)));
  const endings = windows
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e === '.exe' || e === '.cmd')
    : [''];
  const usable = (file: string) => {
    try {
      if (!fs.statSync(file).isFile()) return false;
      if (!windows) {
        fs.accessSync(file, fs.constants.X_OK);
        return true;
      }
      if (/\.exe$/i.test(file)) return true;
      return /\.cmd$/i.test(file) && shimTarget(file) !== null;
    } catch {
      return false;
    }
  };
  const fromEnv = env[envVar];
  const candidates = [...(fromEnv ? [fromEnv] : []), ...dirs.flatMap((d) => endings.map((e) => path.join(d, `${name}${e}`)))];
  let bin = candidates.find(usable) ?? null;
  if (!bin && windows) {
    // Zuletzt fragen, wo Windows selbst das Programm findet: where.exe über den festen Pfad in System32 (nicht über
    // PATH oder den aktuellen Ordner), ohne Shell. Treffer im aktuellen Ordner zählen nicht – die sucht Windows zuerst.
    const whereExe = path.join(env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows', 'System32', 'where.exe');
    const here = path.resolve(process.cwd()).toLowerCase();
    try {
      const out = opts.where
        ? opts.where(whereExe, [name])
        : execFileSync(whereExe, [name], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      bin =
        out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((f) => f && path.win32.isAbsolute(f) && path.dirname(path.resolve(f)).toLowerCase() !== here && usable(f)) ?? null;
    } catch {
      /* nicht gefunden */
    }
  }
  return bin;
}

/** Womit ein gefundenes Programm gestartet wird – immer ohne Shell; ein npm-Starter unter Windows über sein Ziel */
export function launchCommand(bin: string, args: string[], platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(bin)) return { command: bin, args };
  const target = shimTarget(bin);
  if (!target) throw new GenerateError(`${path.basename(bin)} lässt sich nicht direkt starten. Bitte die Windows-Version (.exe) installieren oder den Pfad zur .exe in der Umgebungsvariable angeben.`);
  return /\.exe$/i.test(target) ? { command: target, args } : { command: process.execPath, args: [target, ...args] };
}

function findCached(name: string, envVar: string): string | null {
  const cached = cliLookup.get(name);
  if (cached && Date.now() - cached.at < 30_000) return cached.bin;
  const bin = findProgram(name, envVar);
  cliLookup.set(name, { at: Date.now(), bin });
  return bin;
}
export const findClaudeCode = (): string | null => findCached('claude', 'ELYSIUM_CLAUDE_BIN');
export const findCodex = (): string | null => findCached('codex', 'ELYSIUM_CODEX_BIN');

/** Antwort von `claude -p --output-format json`; null, wenn die Ausgabe nicht lesbar ist */
function readEnvelope(out: string): { is_error?: boolean; result?: unknown; structured_output?: unknown } | null {
  try {
    const parsed: unknown = JSON.parse(out);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const NOT_SIGNED_IN = 'Claude Code ist auf diesem Rechner nicht angemeldet. Starte im Terminal einmal „claude“ und melde dich an.';
const looksLikeSignIn = (s: string) => /\/login|not logged in|log in|invalid api key|authentication|oauth|credential/i.test(s);

/**
 * Claude Code hängt Dateien an, die der Text als „@/pfad/zur/datei“ nennt – von sich aus, auch ohne Werkzeuge. Der Text
 * kommt aber von Benutzern und von fremden Websites. Ein „@“ am Wortanfang geht deshalb als „＠“ hinaus und wird in der
 * Antwort zurückverwandelt; E-Mail-Adressen (Zeichen davor) bleiben, wie sie sind.
 */
export const withoutMentions = (text: string) => text.replace(/(?<![\p{L}\p{N}._%+-])@/gu, '＠');
const mentionsBack = (text: string) => text.replaceAll('＠', '@');

/**
 * Claude Code und Codex laufen als eigenes Programm auf dem Server und brauchen je einige hundert MB. Höchstens so viele
 * zugleich – sonst brächte ein Konto mit vielen Fragen an den Hilfs-Assistenten den Server zum Stehen.
 */
const MAX_PROGRAMS = 3;
let programs = 0;
const oneOfFew =
  (ask: ModelRequest): ModelRequest =>
  async (request) => {
    if (programs >= MAX_PROGRAMS) throw new GenerateError('Gerade laufen schon mehrere KI-Anfragen. Bitte in einem Moment noch einmal versuchen.');
    programs++;
    try {
      return await ask(request);
    } finally {
      programs--;
    }
  };

/**
 * Fragt über das lokal installierte Claude Code (einmaliger Aufruf ohne Dialog). Das Modell bekommt dabei keinerlei
 * Werkzeuge und läuft ohne die persönlichen Anpassungen des Benutzers in einem leeren Ordner – es kann nur Text
 * im verlangten Format zurückgeben, nichts lesen, schreiben oder ausführen.
 */
export function claudeCodeRequest(bin: string): ModelRequest {
  return oneOfFew(({ model, system, user, schema }) =>
    new Promise((resolve, reject) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-ki-'));
      const cleanup = () => fs.rmSync(cwd, { recursive: true, force: true });
      const args = [
        '-p',
        '--output-format', 'json',
        '--json-schema', JSON.stringify(schema),
        '--system-prompt', system,
        '--tools', '', // keine Werkzeuge
        '--settings', '{"permissions":{"deny":["Read"]}}', // auch nicht für Dateien, die der Text mit „@“ nennt
        '--safe-mode', // ohne CLAUDE.md, Plugins, Hooks, eigene Befehle
        '--strict-mcp-config', // ohne angebundene Dienste
        '--disable-slash-commands',
        '--no-session-persistence',
        '--no-chrome',
        '--effort', 'low',
        ...(model ? ['--model', CLI_MODELS[model] ?? model] : []),
      ];
      // Ohne Shell und mit festen Argumenten; die Beschreibung des Benutzers geht über die Standardeingabe
      let launch: { command: string; args: string[] };
      try {
        launch = launchCommand(bin, args);
      } catch (err) {
        cleanup();
        return reject(err);
      }
      const child = spawn(launch.command, launch.args, {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' }, // hängt keine Dateien an
      });
      let out = '';
      let err = '';
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        fn();
      };
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        finish(() => reject(new GenerateError('Claude Code hat nicht rechtzeitig geantwortet. Bitte noch einmal versuchen.')));
      }, CLI_TIMEOUT_MS);

      child.stdout.on('data', (chunk: Buffer) => {
        if (out.length < CLI_MAX_OUTPUT) out += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (err.length < 20_000) err += chunk.toString('utf8');
      });
      child.on('error', (e: NodeJS.ErrnoException) =>
        finish(() => reject(new GenerateError(e.code === 'ENOENT' ? 'Claude Code wurde auf diesem Rechner nicht gefunden.' : `Claude Code ließ sich nicht starten (${e.code ?? 'unbekannt'}).`))),
      );
      child.on('close', () =>
        finish(() => {
          const envelope = readEnvelope(out);
          const said = typeof envelope?.result === 'string' ? envelope.result : '';
          if (!envelope || envelope.is_error) {
            const detail = (said || err).trim();
            if (looksLikeSignIn(detail)) return reject(new GenerateError(NOT_SIGNED_IN));
            return reject(new GenerateError(detail ? `Claude Code meldet: ${detail.slice(0, 200)}` : 'Claude Code hat keine Antwort geliefert.'));
          }
          if (envelope.structured_output && typeof envelope.structured_output === 'object') {
            return resolve({ stopReason: 'end_turn', text: mentionsBack(JSON.stringify(envelope.structured_output)) });
          }
          // Ohne strukturierte Antwort: den JSON-Teil aus dem Text nehmen (falls vorhanden)
          const start = said.indexOf('{');
          const end = said.lastIndexOf('}');
          if (start !== -1 && end > start) return resolve({ stopReason: 'end_turn', text: mentionsBack(said.slice(start, end + 1)) });
          reject(new GenerateError(said ? `Claude Code hat keine Seiten geliefert: ${said.slice(0, 200)}` : 'Claude Code hat keine Seiten geliefert.'));
        }),
      );
      child.stdin.on('error', () => {
        /* Programm hat sich vorzeitig beendet – „close“ meldet den Grund */
      });
      child.stdin.end(withoutMentions(user));
    }));
}

// ---------------------------------------------------------------- Zugang 2: Anthropic-API mit Schlüssel

export function anthropicRequest(apiKey?: string): ModelRequest {
  return async ({ model: chosen, system, user, schema }) => {
    const model = chosen || DEFAULT_MODEL;
    // Ohne Schlüssel aus den Einstellungen nutzt das SDK die Umgebung des Servers (ANTHROPIC_API_KEY …)
    const client = new Anthropic({ ...(apiKey ? { apiKey } : {}), timeout: 10 * 60_000, maxRetries: 1 });
    const base = {
      model,
      // Gestreamt, weil mehrere Seiten Text länger dauern als ein gewöhnliches HTTP-Zeitlimit
      max_tokens: 32_000,
      system,
      messages: [{ role: 'user' as const, content: user }],
      // Denken läuft bei diesen Modellen von selbst; „low“ reicht für Beispieltexte und hält die Wartezeit kurz
      output_config: { effort: 'low' as const, format: { type: 'json_schema' as const, schema } },
    };
    const message = WITH_FALLBACK.has(model)
      ? await client.beta.messages.stream({ ...base, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }).finalMessage()
      : await client.messages.stream(base).finalMessage();
    let text = '';
    for (const block of message.content) if (block.type === 'text') text += block.text;
    return { stopReason: message.stop_reason, text };
  };
}

// ---------------------------------------------------------------- Weitere Anbieter (ohne festes Antwortschema)

/** Diese Zugänge kennen unser Antwortschema nicht verlässlich – es steht deshalb in der Anweisung, die Antwort wird als JSON gelesen */
const withFormat = (system: string, schema: Json) =>
  `${system}\n\nAntworte ausschließlich mit einem einzigen JSON-Objekt – kein Text davor oder danach, keine Markdown-Zäune. Es muss diesem JSON-Schema entsprechen:\n${JSON.stringify(schema)}`;
/** Der JSON-Teil einer Antwort (falls das Modell doch etwas drumherum schreibt) */
const jsonPart = (text: string) => {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start !== -1 && end > start ? text.slice(start, end + 1) : text;
};

const HTTP_TIMEOUT_MS = 10 * 60_000;

/**
 * Weg ins Netz für die Anbieter mit Schlüssel: im Betrieb `ctx.request` – mit den Sperren des Servers (keine internen
 * Adressen, keine Weiterleitungen) –, in Tests austauschbar. Bewusst kein eigenes `fetch`: Die Adresse eines
 * „anderen Anbieters“ wird im Backend eingetragen.
 */
export interface Net {
  send(url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; timeoutMs: number }): Promise<{ status: number; body: string }>;
  /** Fehlertexte der Anbieter gehören ins Server-Protokoll – nicht in die Meldung an den Benutzer */
  warn?(detail: Json): void;
}

async function send(net: Net, url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; timeoutMs: number }, who: string): Promise<{ status: number; data: Json }> {
  let res: { status: number; body: string };
  try {
    res = await net.send(url, init);
  } catch (err) {
    const e = err as { name?: unknown; code?: unknown; message?: unknown; unresolvable?: unknown } | null;
    if (e?.name === 'TimeoutError') throw new GenerateError(`${who} hat nicht rechtzeitig geantwortet. Bitte noch einmal versuchen.`);
    // Den Namen gibt es nicht (oder er ist gerade nicht auflösbar) – meist ein Tippfehler, keine Sperre
    if (e?.unresolvable === true || e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') {
      throw new GenerateError(`Die Adresse wurde nicht gefunden – bitte auf Tippfehler prüfen (unter ${SETTINGS_PATH}).`);
    }
    // Gesperrte Adresse (internes Netz, Dienste des Servers) – die Meldung der Sperre sagt, was gilt
    if (e?.code === 'EFORBIDDENTARGET') throw new GenerateError(`Diese Adresse darf der Server nicht abfragen: ${String(e.message ?? '')} Bitte unter ${SETTINGS_PATH} prüfen.`);
    throw new GenerateError(`Keine Verbindung zu ${who} – stimmt die Adresse, und erreicht der Server das Internet?`);
  }
  try {
    const parsed: unknown = JSON.parse(res.body);
    return { status: res.status, data: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Json) : {} };
  } catch {
    return { status: res.status, data: { error: { message: res.body.slice(0, 300) } } };
  }
}
const postJson = (net: Net, url: string, headers: Record<string, string>, body: Json, who: string) =>
  send(net, url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), timeoutMs: HTTP_TIMEOUT_MS }, who);

/**
 * Fehler des Anbieters als Meldung für den Benutzer. Was der Anbieter dazu schreibt, steht nur im Server-Protokoll:
 * Die Adresse kann auf etwas zeigen, das kein KI-Anbieter ist – dessen Antwort soll nicht im Backend erscheinen.
 */
function httpError(net: Net, who: string, status: number, data: Json, model: string): GenerateError {
  const error = Array.isArray(data) ? undefined : data.error;
  const detail = typeof error === 'string' ? error : error && typeof error === 'object' && typeof (error as Json).message === 'string' ? ((error as Json).message as string) : '';
  net.warn?.({ who, status, detail: detail.slice(0, 500) });
  if (status === 401 || status === 403) return new GenerateError(`${who} hat den API-Schlüssel abgelehnt. Bitte unter ${SETTINGS_PATH} prüfen.`);
  if (status === 404) return new GenerateError(`${who} kennt das Modell „${model}“ nicht (oder die Adresse stimmt nicht). Bitte unter ${SETTINGS_PATH} prüfen.`);
  if (status === 429) return new GenerateError(`Das Anfragelimit bei ${who} ist erreicht. Bitte später noch einmal versuchen.`);
  if (status >= 300 && status < 400) return new GenerateError(`Die Adresse leitet weiter – weitergeleitet wird aus Sicherheitsgründen nicht. Bitte unter ${SETTINGS_PATH} die genaue Adresse der Schnittstelle eintragen.`);
  return new GenerateError(`${who} meldet einen Fehler (${status}). Bitte später noch einmal versuchen – Details stehen im Server-Protokoll.`);
}

/**
 * OpenAI und alle Anbieter mit derselben Schnittstelle („Chat Completions“): Mistral, OpenRouter, Groq, DeepSeek,
 * lokale Modelle über Ollama oder LM Studio … Nicht jeder kennt jedes Antwortformat – abgelehnte werden einfacher wiederholt.
 */
export function openAiRequest(opts: { apiKey?: string; baseUrl?: string; model: string; label: string; net: Net }): ModelRequest {
  const base = opts.baseUrl?.trim() || 'https://api.openai.com/v1';
  return async ({ system, user, schema }) => {
    const url = apiUrl(base, 'chat/completions');
    const messages = [
      { role: 'system', content: withFormat(system, schema) },
      { role: 'user', content: user },
    ];
    const formats: (Json | null)[] = [{ type: 'json_schema', json_schema: { name: 'antwort', schema } }, { type: 'json_object' }, null];
    for (const format of formats) {
      const res = await postJson(opts.net, url, opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}, { model: opts.model, messages, ...(format ? { response_format: format } : {}) }, opts.label);
      if (res.status === 400 && format) continue;
      if (res.status < 200 || res.status >= 300) throw httpError(opts.net, opts.label, res.status, res.data, opts.model);
      const choice = Array.isArray(res.data.choices) ? (res.data.choices[0] as Json | undefined) : undefined;
      const message = (choice?.message ?? {}) as Json;
      const content = message.content;
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (p && typeof p === 'object' && typeof (p as Json).text === 'string' ? (p as Json).text : '')).join('') : '';
      const finish = choice?.finish_reason;
      const stopReason = message.refusal || finish === 'content_filter' ? 'refusal' : finish === 'length' ? 'max_tokens' : 'end_turn';
      return { stopReason, text: jsonPart(text) };
    }
    throw new GenerateError(`${opts.label} hat die Anfrage zurückgewiesen.`);
  };
}

/** Google Gemini über die eigene Schnittstelle (Schlüssel aus Google AI Studio) */
export function geminiRequest(opts: { apiKey: string; model: string; baseUrl?: string; net: Net }): ModelRequest {
  const base = opts.baseUrl?.trim() || 'https://generativelanguage.googleapis.com/v1beta';
  return async ({ system, user, schema }) => {
    const url = apiUrl(base, `models/${encodeURIComponent(opts.model)}:generateContent`);
    const res = await postJson(
      opts.net,
      url,
      { 'x-goog-api-key': opts.apiKey },
      { systemInstruction: { parts: [{ text: withFormat(system, schema) }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { responseMimeType: 'application/json' } },
      'Google Gemini',
    );
    // Gemini meldet einen falschen Schlüssel als 400
    if (res.status === 400 && /api.?key/i.test(JSON.stringify(res.data))) throw httpError(opts.net, 'Google Gemini', 401, res.data, opts.model);
    if (res.status < 200 || res.status >= 300) throw httpError(opts.net, 'Google Gemini', res.status, res.data, opts.model);
    const candidate = Array.isArray(res.data.candidates) ? (res.data.candidates[0] as Json | undefined) : undefined;
    const parts = ((candidate?.content as Json | undefined)?.parts ?? []) as Json[];
    const text = (Array.isArray(parts) ? parts : []).map((p) => (p && !p.thought && typeof p.text === 'string' ? p.text : '')).join('');
    const finish = candidate?.finishReason;
    const blocked = !candidate || (typeof finish === 'string' && /SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(finish));
    return { stopReason: blocked ? 'refusal' : finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn', text: jsonPart(text) };
  };
}

/** Was Codex von sich aus an Werkzeugen mitbringt – für uns alles aus: Es soll nur Text im verlangten Format liefern */
const CODEX_OFF = ['shell_tool', 'unified_exec', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'computer_use', 'apps', 'plugins', 'hooks', 'image_generation', 'in_app_browser', 'view_image', 'skill_search', 'tool_suggest', 'sleep_tool'];

/**
 * Fragt über das lokal installierte Codex (einmaliger Aufruf ohne Dialog): Werkzeuge abgeschaltet, nur lesende
 * Sandbox, ohne die persönliche Konfiguration des Benutzers, in einem leeren Ordner. Die Antwort schreibt Codex in
 * eine Datei, die danach wieder verschwindet.
 */
export function codexRequest(bin: string, model = ''): ModelRequest {
  return oneOfFew(({ system, user, schema }) =>
    new Promise((resolve, reject) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysium-ki-'));
      const work = path.join(dir, 'leer');
      fs.mkdirSync(work);
      const answerFile = path.join(dir, 'antwort.txt');
      const args = [
        'exec',
        '--sandbox', 'read-only',
        '--skip-git-repo-check',
        '--ephemeral',
        '--ignore-user-config',
        '--ignore-rules',
        '--color', 'never',
        ...CODEX_OFF.flatMap((feature) => ['--disable', feature]),
        ...(model ? ['-m', model] : []),
        '-o', answerFile,
        '-C', work,
        '-', // Auftrag kommt über die Standardeingabe
      ];
      let launch: { command: string; args: string[] };
      try {
        launch = launchCommand(bin, args);
      } catch (err) {
        fs.rmSync(dir, { recursive: true, force: true });
        return reject(err);
      }
      const child = spawn(launch.command, launch.args, { cwd: work, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
      let err = '';
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn();
        fs.rmSync(dir, { recursive: true, force: true });
      };
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        finish(() => reject(new GenerateError('Codex hat nicht rechtzeitig geantwortet. Bitte noch einmal versuchen.')));
      }, CLI_TIMEOUT_MS);
      child.stderr.on('data', (chunk: Buffer) => {
        // Codex schreibt seinen Verlauf hierhin – für eine Fehlermeldung zählt das Ende
        err = (err + chunk.toString('utf8')).slice(-4000);
      });
      child.on('error', (e: NodeJS.ErrnoException) =>
        finish(() => reject(new GenerateError(e.code === 'ENOENT' ? 'Codex wurde auf diesem Rechner nicht gefunden.' : `Codex ließ sich nicht starten (${e.code ?? 'unbekannt'}).`))),
      );
      child.on('close', (code) =>
        finish(() => {
          let said = '';
          try {
            said = fs.readFileSync(answerFile, 'utf8');
          } catch {
            /* keine Antwort geschrieben */
          }
          if (said.includes('{') && said.includes('}')) return resolve({ stopReason: 'end_turn', text: mentionsBack(jsonPart(said)) });
          const detail = err.trim().split('\n').filter(Boolean).slice(-3).join(' ');
          if (/not logged in|login|unauthorized|401/i.test(detail)) return reject(new GenerateError('Codex ist auf diesem Rechner nicht angemeldet. Starte im Terminal einmal „codex“ und melde dich an.'));
          reject(new GenerateError(code === 0 ? 'Codex hat keine brauchbare Antwort geliefert.' : `Codex meldet: ${detail.slice(0, 200) || 'unbekannter Fehler'}`));
        }),
      );
      child.stdin.on('error', () => {
        /* Programm hat sich vorzeitig beendet – „close“ meldet den Grund */
      });
      child.stdin.end(`${withFormat(system, schema)}\n\n---\n\n${withoutMentions(user)}`);
    }));
}

// ---------------------------------------------------------------- Modelle des Anbieters auflisten

export interface ModelOption {
  value: string;
  label: string;
}
async function getJson(net: Net, url: string, headers: Record<string, string>, who: string): Promise<Json> {
  const res = await send(net, url, { method: 'GET', headers, timeoutMs: 20_000 }, who);
  if (res.status < 200 || res.status >= 300) throw httpError(net, who, res.status, res.data, '');
  return res.data;
}
/** Was bei OpenAI in der Liste steht, aber keine Texte schreibt (Sprache, Bilder, Einbettungen …) */
const NOT_FOR_TEXT = /embed|whisper|tts|audio|speech|transcri|dall-e|image|realtime|moderation|sora|babbage|davinci|rerank|guard/i;

/**
 * Fragt den Anbieter, welche Modelle er hat – so muss niemand Namen abtippen. Claude Code nennt seine drei Stufen;
 * Codex führt seine Liste selbst in einer Datei neben seiner Anmeldung (die lesen wir, sonst nichts daraus).
 */
function codexModels(): ModelOption[] {
  try {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    const all = parsed && typeof parsed === 'object' && Array.isArray((parsed as Json).models) ? ((parsed as Json).models as Json[]) : [];
    const named = all.filter((m) => m && typeof m.slug === 'string' && m.slug);
    // „hide“ sind interne Modelle (z. B. für automatische Prüfungen) – gibt es keine Angabe, zählen alle
    const shown = named.some((m) => m.visibility === 'list') ? named.filter((m) => m.visibility === 'list') : named;
    return shown.slice(0, 50).map((m) => {
      const name = typeof m.display_name === 'string' && m.display_name ? m.display_name : (m.slug as string);
      return { value: m.slug as string, label: typeof m.description === 'string' && m.description ? `${name} – ${m.description.replace(/\.$/, '')}`.slice(0, 120) : name };
    });
  } catch {
    return [];
  }
}

export async function listModels(kind: Exclude<Access['kind'], null>, opts: { apiKey?: string; baseUrl?: string; net?: Net } = {}): Promise<ModelOption[]> {
  const base = (fallback: string) => opts.baseUrl?.trim() || fallback;
  if (kind === 'claude-code') return MODELS;
  if (kind === 'codex') return codexModels();
  if (kind === 'api') {
    const client = new Anthropic({ ...(opts.apiKey ? { apiKey: opts.apiKey } : {}), timeout: 20_000, maxRetries: 0 });
    const out: ModelOption[] = [];
    try {
      for await (const m of client.models.list({ limit: 100 })) {
        out.push({ value: m.id, label: m.display_name || m.id });
        if (out.length >= 100) break;
      }
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new GenerateError(`Anthropic hat den API-Schlüssel abgelehnt. Bitte unter ${SETTINGS_PATH} prüfen.`);
      if (err instanceof Anthropic.APIConnectionError) throw new GenerateError('Keine Verbindung zu Anthropic – erreicht der Server das Internet?');
      throw new GenerateError('Anthropic hat keine Modell-Liste geliefert.');
    }
    return out;
  }
  const net = opts.net;
  if (!net) throw new GenerateError('Die Modell-Liste lässt sich gerade nicht abfragen.');
  if (kind === 'gemini') {
    const data = await getJson(net, `${apiUrl(base('https://generativelanguage.googleapis.com/v1beta'), 'models')}?pageSize=200`, { 'x-goog-api-key': opts.apiKey ?? '' }, 'Google Gemini');
    return (Array.isArray(data.models) ? (data.models as Json[]) : [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent') && typeof m.name === 'string')
      .map((m) => ({ value: (m.name as string).replace(/^models\//, ''), label: typeof m.displayName === 'string' && m.displayName ? m.displayName : (m.name as string).replace(/^models\//, '') }))
      .slice(0, 200);
  }
  const who = kind === 'openai' ? 'OpenAI' : 'Der Anbieter';
  const data = await getJson(net, apiUrl(base('https://api.openai.com/v1'), 'models'), opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}, who);
  return (Array.isArray(data.data) ? (data.data as Json[]) : [])
    .filter((m) => typeof m.id === 'string' && !NOT_FOR_TEXT.test(m.id as string))
    .sort((a, b) => (typeof b.created === 'number' ? b.created : 0) - (typeof a.created === 'number' ? a.created : 0) || String(a.id).localeCompare(String(b.id)))
    .map((m) => ({ value: m.id as string, label: m.id as string }))
    .slice(0, 200);
}

// ---------------------------------------------------------------- Fragen und Antwort lesen

/** Stellt eine Anfrage und gibt die Antwort als Objekt zurück; Fehler werden zu Meldungen für den Redakteur */
export async function ask(request: ModelRequest, input: ModelRequestInput): Promise<Json> {
  let result: { stopReason: string | null; text: string };
  try {
    result = await request(input);
  } catch (err) {
    if (err instanceof GenerateError) throw err;
    // Reihenfolge: speziell vor allgemein (Verbindungsfehler sind im SDK eine Unterklasse von APIError)
    if (err instanceof Anthropic.AuthenticationError) throw new GenerateError('Der API-Schlüssel wurde abgelehnt. Bitte unter „Einstellungen → KI“ prüfen.');
    if (err instanceof Anthropic.PermissionDeniedError) throw new GenerateError('Der API-Schlüssel darf dieses Modell nicht verwenden.');
    if (err instanceof Anthropic.RateLimitError) throw new GenerateError('Das Anfragelimit des API-Kontos ist erreicht. Bitte später noch einmal versuchen.');
    if (err instanceof Anthropic.BadRequestError) throw new GenerateError(`Die API hat die Anfrage zurückgewiesen: ${err.message.slice(0, 200)}`);
    if (err instanceof Anthropic.APIConnectionError) throw new GenerateError('Keine Verbindung zur API – erreicht der Server das Internet?');
    if (err instanceof Anthropic.APIError) throw new GenerateError(`Die API meldet einen Fehler (${err.status ?? 'unbekannt'}). Bitte später noch einmal versuchen.`);
    if (err instanceof Error && /api.?key|auth/i.test(err.message)) {
      throw new GenerateError('Kein API-Schlüssel gefunden. Bitte unter „Einstellungen → KI“ eintragen.');
    }
    throw err;
  }

  // Erst den Grund des Endes prüfen – bei einer Ablehnung oder einem Abbruch passt der Text nicht zum Format
  if (result.stopReason === 'refusal') throw new GenerateError('Die KI hat diese Anfrage abgelehnt. Bitte anders formulieren.');
  if (result.stopReason === 'max_tokens') throw new GenerateError('Die Antwort wurde zu lang. Bitte den Auftrag in kleinere Schritte teilen.');
  try {
    const parsed: unknown = JSON.parse(result.text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Json;
  } catch {
    /* unten gemeldet */
  }
  throw new GenerateError('Die Antwort der KI war nicht lesbar. Bitte noch einmal versuchen.');
}
