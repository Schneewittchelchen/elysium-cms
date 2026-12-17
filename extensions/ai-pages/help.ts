import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtensionContext } from '@elysium/server/extension';
import { GenerateError, ask, type Json, type ModelRequest } from './access';

/**
 * Hilfs-Assistent (Menü „Infos“): beantwortet Fragen zur Bedienung und Anbindung von Elysium CMS.
 *
 * Er weiß, was in der ausführlichen Referenz des Projekts steht (docs/referenz.md, sonst README) und ein paar Eckdaten
 * dieser Installation – mehr nicht. Mit jeder Frage geht nur ein passender Auszug der Referenz mit, nicht die ganze.
 * Er kann nichts im Backend lesen oder ändern: Er bekommt nur die Frage und antwortet mit Text.
 *
 * Jede Frage kostet Rechenzeit bzw. Geld beim Anbieter: Fragen darf nur, wer das Recht für den Hilfs-Assistenten hat
 * (`ext.ai-pages.help` – die mitgelieferten und alle vor 0.9 angelegten Rollen haben es, siehe grantHelpOnce), und jede Person höchstens
 * HELP_DAILY_LIMIT Fragen am Tag.
 */
export const HELP_CHAPTERS = ['start', 'redaktion', 'medien', 'datensaetze', 'seo', 'frontend', 'editor', 'typen', 'api', 'mcp', 'extensions', 'benutzer', 'betrieb', 'sicherheit'] as const;

const MAX_QUESTION = 2000;
const MAX_TURNS = 8;
const MAX_TURN_LENGTH = 4000;
/** So viele Fragen stellt eine Person höchstens am Tag */
export const HELP_DAILY_LIMIT = 50;
/** So viel der Referenz geht höchstens mit einer Frage mit (Zeichen; die ganze Referenz ist rund 140 000) */
const EXCERPT_LENGTH = 30_000;

let dailyLimit = HELP_DAILY_LIMIT;
/** Für Tests: eine kleinere Tagesgrenze (null = wieder die übliche) */
export function setHelpDailyLimitForTests(limit: number | null) {
  dailyLimit = limit ?? HELP_DAILY_LIMIT;
}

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

/** Häufige Wörter, die nichts über das Thema einer Frage sagen */
const STOPWORDS = new Set(
  'eine einen einer eines einem dass wird werden wurde kann kannst können muss soll sollte sind auch noch oder aber wenn dann mein meine meinen meiner mich dich sich nicht über unter beim diese dieser dieses diesem gibt geht gehen mache machen macht habe haben hast warum welche welcher welches womit wofür etwas einmal immer elysium bitte danke what does with have from this that where when which there your about would could should into'.split(' '),
);
/** Ein grober Wortstamm, damit „Webhooks“ auch „Webhook“ findet */
const stem = (word: string) => (word.length > 5 ? word.replace(/(en|er|es|e|s|n)$/, '') : word);

/**
 * Die Abschnitte der Referenz, die am besten zur Frage passen – in der Reihenfolge der Referenz, zusammen höchstens
 * `max` Zeichen. Bewertet wird, wie oft die Wörter der Frage in Überschrift und Text eines Abschnitts vorkommen.
 * Passt nichts, geht der Anfang der Referenz mit.
 */
export function manualExcerpt(doc: string, query: string, max = EXCERPT_LENGTH): string {
  if (doc.length <= max) return doc;
  // Abschnitte an Überschriften (nicht innerhalb von Code-Blöcken); Unterabschnitte merken sich ihre Oberüberschrift
  const sections: { heading: string; parent: string; text: string }[] = [];
  let current = { heading: '', parent: '', lines: [] as string[] };
  let parent = '';
  let fenced = false;
  const close = () => {
    if (current.lines.length) sections.push({ heading: current.heading, parent: current.parent, text: current.lines.join('\n') });
  };
  for (const line of doc.split('\n')) {
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    const heading = !fenced && /^(#{1,6})\s+\S/.exec(line);
    if (heading) {
      close();
      const level = heading[1]!.length;
      if (level <= 2) parent = '';
      current = { heading: line, parent: level > 2 ? parent : '', lines: [line] };
      if (level <= 2) parent = line;
    } else current.lines.push(line);
  }
  close();

  const terms = [...new Set((query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]{3,}/gu) ?? []).filter((w) => !STOPWORDS.has(w)).map(stem))];
  const count = (text: string, term: string) => {
    let n = 0;
    for (let i = text.indexOf(term); i !== -1 && n < 5; i = text.indexOf(term, i + term.length)) n++;
    return n;
  };
  const scored = sections.map((sec, index) => {
    const head = `${sec.parent} ${sec.heading}`.toLowerCase();
    const body = sec.text.toLowerCase();
    const score = terms.reduce((sum, term) => sum + (head.includes(term) ? 5 : 0) + count(body, term), 0);
    // Unterabschnitte tragen ihre Oberüberschrift mit, damit der Zusammenhang klar bleibt
    const text = sec.parent ? `${sec.parent}\n${sec.text}` : sec.text;
    return { index, score, text };
  });

  const chosen: typeof scored = [];
  let used = 0;
  for (const sec of [...scored].filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (used + sec.text.length > max) {
      if (!chosen.length) chosen.push({ ...sec, text: sec.text.slice(0, max) });
      continue;
    }
    chosen.push(sec);
    used += sec.text.length;
  }
  if (!chosen.length) return doc.slice(0, max);
  return chosen
    .sort((a, b) => a.index - b.index)
    .map((x) => x.text.trim())
    .join('\n\n[…]\n\n');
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

Was dir zur Verfügung steht: die Abschnitte der Dokumentation des Projekts, die zur Frage passen (unten; „[…]“ markiert Auslassungen) und ein paar Angaben zu dieser Installation und zur fragenden Person, die mit jeder Frage mitkommen. Du siehst weder Inhalte noch Einstellungen des Backends, und du kannst dort nichts ändern – du erklärst, die Person klickt selbst.

So hilfst du am besten:
- Antworte kurz und konkret, mit dem Weg durch die Oberfläche (Menüpunkt, dann Knopf oder Reiter), so wie er im Backend heißt. Wer Code braucht, bekommt ein kurzes Beispiel.
- Stütze dich auf die Dokumentation. Steht etwas in den Abschnitten unten nicht, sag das offen, statt zu raten, und verweise auf das passende Kapitel – ein erfundener Menüpunkt kostet die Person mehr Zeit als ein „das weiß ich nicht“.
- Berücksichtige die Rechte der Person: Fehlt ihr für den beschriebenen Weg ein Recht, sag dazu, wer helfen kann (jemand mit Verwaltungsrechten).
- Antworte in der Sprache der Frage.
- Fragen, die nichts mit Elysium CMS oder der eigenen Website zu tun haben, lehnst du freundlich in einem Satz ab.

Die Kapitel der Dokumentation im Backend (Menü „Infos“ → „Dokumentation“), auf die du mit „chapter“ verweisen kannst:
start = Erste Schritte · redaktion = Inhalte pflegen · medien = Medien · datensaetze = Datensätze · seo = SEO, Weiterleitungen & Planung · frontend = Frontend anbinden · editor = Visueller Editor & Vorschau · typen = Inhaltstypen & Felder · api = Schnittstellen · mcp = KI-Agenten (MCP) · extensions = Extensions · benutzer = Benutzer & Rollen · betrieb = Betrieb · sicherheit = Sicherheit

<dokumentation>
${doc}
</dokumentation>`;

export interface HelpDeps {
  /** Recht für den Hilfs-Assistenten – ohne es keine Fragen (jede kostet beim Anbieter) */
  permission: string;
  access(): { label: string; request: ModelRequest } | null;
  /** Zugänge, die auf diesem Server nicht gehen können (z. B. Claude Code in Docker) – für die Einstellungen */
  unavailable(): string[];
  /** Warum kein Zugang da ist (mit dem, was zu tun ist); leer, wenn es einen gibt */
  noAccess(): string;
  model(): string;
}

/**
 * Einmal beim ersten Start mit 0.9: Bis 0.8 durfte jede angemeldete Person den Hilfs-Assistenten fragen, jetzt hängt er
 * am eigenen Recht. Damit nach dem Update niemand etwas verliert, bekommt es jede bestehende Rolle (außer denen mit
 * allen Rechten und denen, die es schon haben). Vermerkt in der eigenen Tabelle der Extension – wer das Recht danach
 * einer Rolle wegnimmt, bekommt es nicht zurück. Bei einer neuen Installation gibt es beim ersten Start noch keine
 * Rollen (die mitgelieferten haben das Recht schon); dann wird nur vermerkt.
 *
 * Bewusst keine Migration der Datenbank: Eine neue Schema-Version ließe den Update-Ablauf die Rückkehr zur vorigen
 * Version nur mit der Sicherung von vor dem Update zu. Und bewusst unabhängig davon, ob die Extension eingeschaltet ist:
 * Das Recht ist auch dann registriert und in den Rollen abwählbar, ohne die Extension aber wirkungslos (ihre Routen
 * antworten nicht). Wird sie später eingeschaltet, haben die Rollen es also schon – wie es bis 0.8 für alle galt.
 */
export function grantHelpOnce(db: ExtensionContext['db'], permission: string) {
  db.exec('CREATE TABLE IF NOT EXISTS ext_ai_pages_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const MARKER = 'help-permission-granted';
  db.transaction(() => {
    if (db.prepare('SELECT 1 FROM ext_ai_pages_state WHERE key = ?').get(MARKER)) return;
    const roles = db.prepare('SELECT id, permissions FROM roles').all() as { id: number; permissions: string }[];
    const update = db.prepare('UPDATE roles SET permissions = ? WHERE id = ?');
    for (const role of roles) {
      let list: unknown;
      try {
        list = JSON.parse(role.permissions);
      } catch {
        continue;
      }
      if (!Array.isArray(list) || list.includes('*') || list.includes(permission)) continue;
      update.run(JSON.stringify([...list, permission]), role.id);
    }
    db.prepare('INSERT INTO ext_ai_pages_state (key, value) VALUES (?, ?)').run(MARKER, new Date().toISOString());
  })();
}

export function registerHelp(ctx: ExtensionContext, deps: HelpDeps) {
  /** Fragen je Person am heutigen Tag (nur im Arbeitsspeicher – ein Neustart fängt neu an) */
  const asked = new Map<number, { day: string; count: number }>();
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  };

  ctx.routes((app, { guard }) => {
    /** Gibt es einen Zugang zur KI – und darf diese Person fragen? (Die Oberfläche zeigt sonst, was zu tun ist) */
    app.get('/help', { preHandler: guard() }, async (req) => {
      const unavailable = deps.unavailable();
      if (!req.auth!.can(deps.permission)) {
        return {
          available: false,
          allowed: false,
          via: null,
          reason: 'Dir fehlt das Recht, den Hilfs-Assistenten zu fragen. Jemand mit Verwaltungsrechten kann es dir unter „Benutzer → Rollen“ geben.',
          unavailable,
        };
      }
      const via = deps.access();
      return { available: !!via, allowed: true, via: via?.label ?? null, reason: via ? null : deps.noAccess() || null, unavailable };
    });

    // Jede Frage kostet Rechenzeit bzw. Geld – deshalb eng begrenzt: Recht, Länge, Verlauf, Anfragen je Absender und je Tag
    app.post('/help', { preHandler: guard(deps.permission), bodyLimit: 64 * 1024, config: { rateLimit: { max: 15, timeWindow: '5 minutes' } } }, async (req, reply) => {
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
      const day = today();
      const mine = asked.get(user.id);
      const count = mine?.day === day ? mine.count : 0;
      if (count >= dailyLimit) {
        return reply.code(429).send({
          error: 'DAILY_LIMIT',
          message: `Für heute hast du dem Hilfs-Assistenten schon ${dailyLimit} Fragen gestellt – mehr gehen an einem Tag nicht. Morgen geht es weiter; bis dahin hilft die Dokumentation unter „Infos → Dokumentation“.`,
        });
      }
      asked.set(user.id, { day, count: count + 1 });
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
          // Nur die Abschnitte, die zur Frage (und den letzten Fragen davor) passen
          system: system(manualExcerpt(readManual(), [question, ...history.filter((t) => t.role === 'user').slice(-2).map((t) => t.text)].join('\n'))),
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
