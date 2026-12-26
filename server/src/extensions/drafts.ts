import crypto from 'node:crypto';
import type { AppContext } from '../core/context';
import { conflict, notFound } from '../lib/errors';
import { extensionGuide } from './ai-guide';
import { CHECKED_MARK } from './checked';
import { inspectExtension, MAX_CODE, type Inspection } from './inspect';

/**
 * Entwürfe für Extensions, die die KI schreibt.
 *
 * Der Code entsteht hier auf dem Server, wird gelesen und geprüft (`inspect.ts`) – und bleibt hier. Ausgeführt wird er
 * erst nach der Freigabe: Der Browser schickt dafür nur die Nummer des Entwurfs und die Prüfsumme dessen, was er
 * gezeigt hat; Code nimmt der Server von dort nie entgegen. Entwürfe gehören der Person, die sie angefordert hat, und
 * liegen nur im Arbeitsspeicher.
 */
const KEEP_MS = 24 * 60 * 60_000;
const PER_USER = 5;
/** So oft darf die KI nachbessern, wenn die Prüfung etwas beanstandet */
const ATTEMPTS = 3;

/** Erste Zeile jeder Datei – daran erkennt der Server sie wieder und sichert sie zusätzlich ab (checked.ts) */
export const HEAD = `${CHECKED_MARK} – von der KI geschrieben. Bitte stehen lassen: An dieser Zeile hängt ein zusätzlicher Schutz.`;
const HEAD_LINE = new RegExp(`^${CHECKED_MARK}.*$`, 'gm');

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'summary', 'steps', 'impossible'],
  properties: { code: { type: 'string' }, summary: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } }, impossible: { type: 'string' } },
} as const;

export interface DraftVersion {
  code: string;
  /** In Worten der KI – was die Extension wirklich kann, steht in `inspection` */
  summary: string;
  steps: string[];
  inspection: Inspection;
}
export interface Draft {
  id: string;
  userId: number;
  wish: string;
  createdAt: number;
  state: 'working' | 'ready' | 'failed';
  /** Warum es (diesmal) nicht geklappt hat – ein früherer Stand bleibt dabei erhalten */
  error: string | null;
  /** Was die Prüfung am letzten Versuch beanstandet hat */
  problems: string[];
  version: DraftVersion | null;
}

const short = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export class ExtensionDrafts {
  private readonly items = new Map<string, Draft>();
  /** Inhaltstypen frisch installierter Extensions – angemeldet werden sie erst beim nächsten Start */
  private readonly promised = new Set<string>();
  constructor(private readonly ctx: AppContext) {}

  /** Prüft den Code gegen diese Installation: Regeln, vergebener Name, vergebene Inhaltstypen */
  inspect(code: string): Inspection {
    const found = inspectExtension(code, { takenTypes: (key) => this.promised.has(key) || !!this.ctx.contentTypes.get(key) });
    if (this.ctx.extensions.has(found.name)) found.problems.push(`Eine Extension „${found.name}“ gibt es schon – nimm einen anderen Namen.`);
    return found;
  }

  get(id: string, userId: number): Draft {
    this.tidy();
    const draft = this.items.get(id);
    if (!draft || draft.userId !== userId) throw notFound('Diesen Entwurf gibt es nicht mehr. Beschreib noch einmal, was du brauchst.');
    return draft;
  }

  start(userId: number, wish: string): Draft {
    this.tidy();
    this.assertIdle(userId);
    const mine = [...this.items.values()].filter((d) => d.userId === userId).sort((a, b) => a.createdAt - b.createdAt);
    for (const old of mine.slice(0, Math.max(0, mine.length - PER_USER + 1))) this.items.delete(old.id);
    const draft: Draft = { id: crypto.randomUUID(), userId, wish, createdAt: Date.now(), state: 'working', error: null, problems: [], version: null };
    this.items.set(draft.id, draft);
    void this.write(draft, wish);
    return draft;
  }

  revise(id: string, userId: number, change: string): Draft {
    const draft = this.get(id, userId);
    this.assertIdle(userId);
    draft.state = 'working';
    draft.error = null;
    draft.problems = [];
    void this.write(draft, draft.version ? `Ursprünglicher Wunsch:\n${draft.wish}\n\nBisheriger Code:\n${draft.version.code}\n\nÄndere daran Folgendes und lass den Rest, wie er ist:\n${change}` : `${draft.wish}\n\nDazu noch:\n${change}`);
    return draft;
  }

  /** Installiert: Der Entwurf ist fertig, seine Inhaltstypen sind vergeben */
  installed(id: string, types: string[]) {
    for (const key of types) this.promised.add(key);
    this.remove(id);
  }

  remove(id: string) {
    this.items.delete(id);
  }

  private assertIdle(userId: number) {
    if ([...this.items.values()].some((d) => d.userId === userId && d.state === 'working')) throw conflict('Die KI schreibt gerade noch an deinem letzten Entwurf. Einen Moment bitte.');
  }
  private tidy() {
    for (const d of this.items.values()) if (d.state !== 'working' && Date.now() - d.createdAt > KEEP_MS) this.items.delete(d.id);
  }

  private async write(draft: Draft, task: string): Promise<void> {
    const fail = (error: string) => {
      draft.state = draft.version ? 'ready' : 'failed';
      draft.error = error;
    };
    try {
      const model = this.ctx.extensions.aiModel();
      if (!model) return fail('Die KI ist nicht eingeschaltet – siehe „Einstellungen → KI“.');
      const types = this.ctx.contentTypes.list().map((t) => `${t.key} (${t.name}, ${t.kind === 'record' ? 'Datensatz' : 'Element'}): ${t.fields.map((f) => `${f.key}:${f.type}`).join(', ')}`);
      const about = `<installation>\nVergebene Namen: ${this.ctx.extensions.list().map((e) => e.name).join(', ') || 'keine'}\nVorhandene Inhaltstypen:\n${types.join('\n').slice(0, 12_000) || 'keine'}\n</installation>\n\n`;
      let request = `<wunsch>\n${task}\n</wunsch>`;
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        const answer = await model.ask({ system: extensionGuide(), user: about + request, schema: SCHEMA });
        const impossible = short(answer.impossible, 1000);
        const written = typeof answer.code === 'string' ? answer.code.replace(/\r\n?/g, '\n').replace(HEAD_LINE, '').trim() : '';
        const code = `${HEAD}\n${written}\n`;
        if (impossible && written.length < 50) return fail(impossible);
        const inspection = this.inspect(code);
        draft.problems = inspection.problems;
        if (inspection.problems.length === 0) {
          const steps = (Array.isArray(answer.steps) ? answer.steps : []).map((s) => short(s, 300)).filter(Boolean).slice(0, 8);
          draft.version = { code, summary: short(answer.summary, 2000), steps, inspection };
          draft.state = 'ready';
          draft.error = null;
          return;
        }
        request = `<wunsch>\n${task}\n</wunsch>\n\nDein letzter Versuch:\n${code.slice(0, MAX_CODE)}\n\nDie Prüfung lehnt ihn ab:\n- ${inspection.problems.join('\n- ')}\n\nBehebe das und gib die ganze Datei noch einmal aus.`;
      }
      fail('Die KI hat keinen Code geschrieben, der die Prüfung besteht. Beschreib den Wunsch einfacher oder in kleineren Schritten.');
    } catch (err) {
      this.ctx.log.warn({ err }, 'KI-Entwurf für eine Extension fehlgeschlagen');
      fail((err as { forPeople?: boolean })?.forPeople ? (err as Error).message : 'Das hat nicht geklappt. Bitte noch einmal versuchen.');
    }
  }
}
