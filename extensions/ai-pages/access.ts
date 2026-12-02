import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

/**
 * Zugang zu Claude – zwei Wege, nach außen dieselbe Funktion (Anweisung + Eingabe + Antwortformat → JSON):
 *  - Claude Code (Standard): das auf diesem Rechner installierte und angemeldete Programm – kein Schlüssel nötig
 *  - Anthropic-API: mit einem API-Schlüssel aus den Einstellungen (Abrechnung nach Verbrauch)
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

let cliLookup: { at: number; bin: string | null } | null = null;
/**
 * Sucht das Programm `claude`. Der Pfad kommt nur vom Betreiber des Servers (PATH, übliche Installationsorte oder
 * MEDIEND_CLAUDE_BIN) – bewusst nicht aus den Einstellungen im Backend, damit sich darüber kein beliebiges
 * Programm starten lässt.
 */
export function findClaudeCode(): string | null {
  if (cliLookup && Date.now() - cliLookup.at < 30_000) return cliLookup.bin;
  const home = os.homedir();
  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
  ].filter(Boolean);
  const candidates = [...(process.env.MEDIEND_CLAUDE_BIN ? [process.env.MEDIEND_CLAUDE_BIN] : []), ...dirs.map((d) => path.join(d, 'claude'))];
  const bin =
    candidates.find((file) => {
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    }) ?? null;
  cliLookup = { at: Date.now(), bin };
  return bin;
}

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
 * Fragt über das lokal installierte Claude Code (einmaliger Aufruf ohne Dialog). Das Modell bekommt dabei keinerlei
 * Werkzeuge und läuft ohne die persönlichen Anpassungen des Benutzers in einem leeren Ordner – es kann nur Text
 * im verlangten Format zurückgeben, nichts lesen, schreiben oder ausführen.
 */
export function claudeCodeRequest(bin: string): ModelRequest {
  return ({ model, system, user, schema }) =>
    new Promise((resolve, reject) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mediend-ki-'));
      const cleanup = () => fs.rmSync(cwd, { recursive: true, force: true });
      const args = [
        '-p',
        '--output-format', 'json',
        '--json-schema', JSON.stringify(schema),
        '--system-prompt', system,
        '--tools', '', // keine Werkzeuge
        '--safe-mode', // ohne CLAUDE.md, Plugins, Hooks, eigene Befehle
        '--strict-mcp-config', // ohne angebundene Dienste
        '--disable-slash-commands',
        '--no-session-persistence',
        '--no-chrome',
        '--effort', 'low',
        ...(CLI_MODELS[model] ? ['--model', CLI_MODELS[model]!] : []),
      ];
      // Ohne Shell und mit festen Argumenten; die Beschreibung des Benutzers geht über die Standardeingabe
      const child = spawn(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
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
            return resolve({ stopReason: 'end_turn', text: JSON.stringify(envelope.structured_output) });
          }
          // Ohne strukturierte Antwort: den JSON-Teil aus dem Text nehmen (falls vorhanden)
          const start = said.indexOf('{');
          const end = said.lastIndexOf('}');
          if (start !== -1 && end > start) return resolve({ stopReason: 'end_turn', text: said.slice(start, end + 1) });
          reject(new GenerateError(said ? `Claude Code hat keine Seiten geliefert: ${said.slice(0, 200)}` : 'Claude Code hat keine Seiten geliefert.'));
        }),
      );
      child.stdin.on('error', () => {
        /* Programm hat sich vorzeitig beendet – „close“ meldet den Grund */
      });
      child.stdin.end(user);
    });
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

// ---------------------------------------------------------------- Fragen und Antwort lesen

/** Stellt eine Anfrage und gibt die Antwort als Objekt zurück; Fehler werden zu Meldungen für den Redakteur */
export async function ask(request: ModelRequest, input: ModelRequestInput): Promise<Json> {
  let result: { stopReason: string | null; text: string };
  try {
    result = await request(input);
  } catch (err) {
    if (err instanceof GenerateError) throw err;
    // Reihenfolge: speziell vor allgemein (Verbindungsfehler sind im SDK eine Unterklasse von APIError)
    if (err instanceof Anthropic.AuthenticationError) throw new GenerateError('Der API-Schlüssel wurde abgelehnt. Bitte in den Einstellungen der Extension prüfen.');
    if (err instanceof Anthropic.PermissionDeniedError) throw new GenerateError('Der API-Schlüssel darf dieses Modell nicht verwenden.');
    if (err instanceof Anthropic.RateLimitError) throw new GenerateError('Das Anfragelimit des API-Kontos ist erreicht. Bitte später noch einmal versuchen.');
    if (err instanceof Anthropic.BadRequestError) throw new GenerateError(`Die API hat die Anfrage zurückgewiesen: ${err.message.slice(0, 200)}`);
    if (err instanceof Anthropic.APIConnectionError) throw new GenerateError('Keine Verbindung zur API – erreicht der Server das Internet?');
    if (err instanceof Anthropic.APIError) throw new GenerateError(`Die API meldet einen Fehler (${err.status ?? 'unbekannt'}). Bitte später noch einmal versuchen.`);
    if (err instanceof Error && /api.?key|auth/i.test(err.message)) {
      throw new GenerateError('Kein API-Schlüssel gefunden. Bitte in den Einstellungen der Extension eintragen.');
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
