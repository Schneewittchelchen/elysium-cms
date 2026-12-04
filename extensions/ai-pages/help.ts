import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtensionContext } from '@elysium/server/extension';
import { GenerateError, ask, type Json, type ModelRequest } from './access';

/**
 * Hilfs-Assistent (Menü „Infos“): beantwortet Fragen zur Bedienung und Anbindung von Elysium CMS.
 *
 * Er weiß, was in der ausführlichen Referenz des Projekts steht (docs/referenz.md, sonst README) und ein paar Eckdaten
 * dieser Installation – mehr nicht.
 * Er kann nichts im Backend lesen oder ändern: Er bekommt nur die Frage und antwortet mit Text.
 */
export const HELP_CHAPTERS = ['start', 'redaktion', 'medien', 'datensaetze', 'seo', 'frontend', 'editor', 'typen', 'api', 'mcp', 'extensions', 'benutzer', 'betrieb', 'sicherheit'] as const;

const MAX_QUESTION = 2000;
const MAX_TURNS = 8;
const MAX_TURN_LENGTH = 4000;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Die ausführliche Referenz (deutsch) – die README ist nur der Einstieg; fehlt die Referenz, gilt die README */
const SOURCES = [path.join(ROOT, 'docs', 'referenz.md'), path.join(ROOT, 'README.md')];
let manual: { file: string; mtime: number; text: string } | null = null;
/** Die Dokumentation des Projekts; neu gelesen, wenn sich die Datei ändert */
function readManual(): string {
  for (const file of SOURCES) {
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (!manual || manual.file !== file || manual.mtime !== mtime) manual = { file, mtime, text: fs.readFileSync(file, 'utf8') };
      return manual.text;
    } catch {
      /* nächste Quelle */
    }
  }
  return '';
}

const SCHEMA: Json = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'chapter'],
  properties: {
    answer: { type: 'string', description: 'Die Antwort. Schlichter Text; erlaubt sind `Code`, **fett**, Zeilen mit „- “ als Liste und „1. “ als Schritte.' },
    chapter: { type: ['string', 'null'], enum: [...HELP_CHAPTERS, null], description: 'Kapitel der Dokumentation im Backend, das am besten weiterhilft – oder null.' },
  },
};

const system = (doc: string) => `Du bist der Hilfs-Assistent im Backend von Elysium CMS, einem Headless-CMS. Menschen, die dort gerade arbeiten, fragen dich, wie etwas geht: Redakteurinnen, die eine Seite pflegen, Entwickler, die ein Frontend anbinden, Leute, die die Installation betreiben.

Was dir zur Verfügung steht: die vollständige Dokumentation des Projekts (unten) und ein paar Angaben zu dieser Installation und zur fragenden Person, die mit jeder Frage mitkommen. Du siehst weder Inhalte noch Einstellungen des Backends, und du kannst dort nichts ändern – du erklärst, die Person klickt selbst.

So hilfst du am besten:
- Antworte kurz und konkret, mit dem Weg durch die Oberfläche (Menüpunkt, dann Knopf oder Reiter), so wie er im Backend heißt. Wer Code braucht, bekommt ein kurzes Beispiel.
- Stütze dich auf die Dokumentation. Steht etwas dort nicht, sag das offen, statt zu raten – ein erfundener Menüpunkt kostet die Person mehr Zeit als ein „das weiß ich nicht“.
- Berücksichtige die Rechte der Person: Fehlt ihr für den beschriebenen Weg ein Recht, sag dazu, wer helfen kann (jemand mit Verwaltungsrechten).
- Antworte in der Sprache der Frage.
- Fragen, die nichts mit Elysium CMS oder der eigenen Website zu tun haben, lehnst du freundlich in einem Satz ab.

Die Kapitel der Dokumentation im Backend (Menü „Infos“ → „Dokumentation“), auf die du mit „chapter“ verweisen kannst:
start = Erste Schritte · redaktion = Inhalte pflegen · medien = Medien · datensaetze = Datensätze · seo = SEO, Weiterleitungen & Planung · frontend = Frontend anbinden · editor = Visueller Editor & Vorschau · typen = Inhaltstypen & Felder · api = Schnittstellen · mcp = KI-Agenten (MCP) · extensions = Extensions · benutzer = Benutzer & Rollen · betrieb = Betrieb · sicherheit = Sicherheit

<dokumentation>
${doc}
</dokumentation>`;

export interface HelpDeps {
  access(): { label: string; request: ModelRequest } | null;
  /** Warum kein Zugang da ist (mit dem, was zu tun ist); leer, wenn es einen gibt */
  noAccess(): string;
  model(): string;
}

export function registerHelp(ctx: ExtensionContext, deps: HelpDeps) {
  ctx.routes((app, { guard }) => {
    /** Gibt es einen Zugang zur KI? (Die Oberfläche zeigt sonst, was zu tun ist) */
    app.get('/help', { preHandler: guard() }, async () => {
      const via = deps.access();
      return { available: !!via, via: via?.label ?? null, reason: via ? null : deps.noAccess() || null };
    });

    // Jede Frage kostet Rechenzeit bzw. Geld – deshalb eng begrenzt: Länge, Verlauf, Anfragen je Absender
    app.post('/help', { preHandler: guard(), bodyLimit: 64 * 1024, config: { rateLimit: { max: 15, timeWindow: '5 minutes' } } }, async (req, reply) => {
      const body = (req.body ?? {}) as { question?: unknown; history?: unknown };
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!question) return reply.code(400).send({ error: 'BAD_REQUEST', message: 'Stell eine Frage.' });
      if (question.length > MAX_QUESTION) return reply.code(400).send({ error: 'BAD_REQUEST', message: `Die Frage ist zu lang (höchstens ${MAX_QUESTION} Zeichen).` });
      const history = (Array.isArray(body.history) ? body.history : [])
        .filter((t): t is { role: 'user' | 'assistant'; text: string } => !!t && typeof t === 'object' && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string')
        .slice(-MAX_TURNS)
        .map((t) => ({ role: t.role, text: t.text.slice(0, MAX_TURN_LENGTH) }));

      const via = deps.access();
      if (!via) {
        return reply.code(409).send({ error: 'NO_ACCESS', message: deps.noAccess() || 'Es ist kein Zugang zur KI eingerichtet – siehe „Einstellungen → KI“.' });
      }
      const user = req.auth!.user;
      const types = ctx.content.contentTypes.list();
      const about = [
        `Sprachen: ${ctx.content.translations.languages().map((l) => `${l.name} (${l.code})`).join(', ') || 'nur die Standardsprache'}`,
        `Elemente (Bausteine): ${types.filter((t) => t.kind === 'element').map((t) => t.name).join(', ') || 'keine'}`,
        `Datensatz-Typen: ${types.filter((t) => t.kind === 'record').map((t) => t.name).join(', ') || 'keine'}`,
        `Fragende Person – Rollen: ${user.roles.map((r) => r.name).join(', ') || 'keine'}; Rechte: ${user.permissions.includes('*') ? 'alle' : user.permissions.join(', ') || 'keine'}${user.pageMounts ? '; auf einen Teil des Seitenbaums beschränkt' : ''}`,
      ].join('\n');
      const talk = history.map((t) => `${t.role === 'user' ? 'Frage' : 'Antwort'}: ${t.text}`).join('\n\n');
      try {
        const result = await ask(via.request, {
          model: deps.model(),
          system: system(readManual()),
          user: `<installation>\n${about}\n</installation>\n\n${talk ? `<bisheriges_gespraech>\n${talk}\n</bisheriges_gespraech>\n\n` : ''}Frage: ${question}`,
          schema: SCHEMA,
        });
        const answer = typeof result.answer === 'string' ? result.answer.trim() : '';
        if (!answer) throw new GenerateError('Die KI hat keine Antwort geliefert. Bitte noch einmal versuchen.');
        const chapter = (HELP_CHAPTERS as readonly string[]).includes(String(result.chapter)) ? String(result.chapter) : null;
        return { answer: answer.slice(0, 8000), chapter };
      } catch (err) {
        if (err instanceof GenerateError) return reply.code(502).send({ error: 'AI_FAILED', message: err.message });
        throw err;
      }
    });
  });
}
