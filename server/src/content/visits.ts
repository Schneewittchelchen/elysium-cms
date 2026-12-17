import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { normalizePath } from './delivery';

/**
 * Statistiken: wie die Website besucht wird – ohne Cookies und ohne Personen zu speichern.
 *
 * Gezählt wird, was die Website meldet (ein kurzer Aufruf je Seitenansicht, siehe routes/visits.ts). Gespeichert
 * werden nur Summen je Tag: Aufrufe, Besucher, Besuche mit nur einer Seite, Dauer – und je Tag, wie oft ein Gerät,
 * ein Browser, eine Herkunft, eine Einstiegsseite oder ein Ereignis vorkam. Um Besucher von Aufrufen zu
 * unterscheiden, entsteht aus Adresse und Browser ein Fingerabdruck mit einem Zufallswert, der jeden Tag wechselt:
 * Er lässt sich weder zurückrechnen noch über Tage hinweg wiedererkennen, und er wird gelöscht, sobald der Tag vorbei ist.
 */
export type VisitRange = '7d' | '30d' | '90d' | '12m';
export const VISIT_RANGES: VisitRange[] = ['7d', '30d', '90d', '12m'];
/** Sammelzeile, wenn an einem Tag zu viele verschiedene Werte gemeldet werden (Schutz vor Müll) */
export const VISITS_OTHER = '(weitere)';
const MAX_UNKNOWN_PATHS = 300;
const MAX_FACTS = 300;
const KEEP_MONTHS = 25;
/** Liegt zwischen zwei Aufrufen mehr Zeit, zählt die Pause nicht zur Besuchsdauer */
const PAUSE_MS = 30 * 60 * 1000;
const ONLINE_MS = 5 * 60 * 1000;
const BOTS = /bot\b|bot[/;) ]|crawl|spider|slurp|headless|lighthouse|pagespeed|monitor|uptime|pingdom|statuscake|curl\/|wget|python|axios|node-fetch|undici|go-http|okhttp|java\/|scrapy|facebookexternalhit|whatsapp|telegram|embedly|preview|feedfetcher|validator/i;

/** Was je Tag und Wert gezählt wird */
export type VisitFact = 'source' | 'campaign' | 'device' | 'browser' | 'os' | 'lang' | 'entry' | 'event';

export interface VisitInput {
  path: string;
  /** Rechnername der Seite, von der der Besuch kam – leer bei direktem Aufruf oder Wechsel innerhalb der Website */
  source?: string;
  /** Name der Kampagne aus dem Link (utm_campaign bzw. utm_source) */
  campaign?: string;
  /** Breite des Browserfensters – daraus ergibt sich die Geräteart */
  width?: number;
  /** Accept-Language des Browsers */
  language?: string;
  ip: string;
  userAgent: string;
}
export interface VisitPoint {
  /** Tag (JJJJ-MM-TT) oder Monat (JJJJ-MM) */
  date: string;
  views: number;
  visitors: number;
}
export interface VisitTotals {
  views: number;
  visitors: number;
  /** Besuche, bei denen nur eine Seite aufgerufen wurde */
  bounces: number;
  /** Zusammengezählte Dauer aller Besuche in Sekunden */
  duration: number;
}
export interface VisitCount {
  value: string;
  count: number;
}
export interface VisitPageRow {
  path: string;
  pageId: number | null;
  title: string | null;
  views: number;
  visitors: number;
}
/**
 * Was jemand von einer Seite in der Auswertung sieht: `open` – im eigenen Bereich, mit Weg in den Editor; `named` –
 * fremd, aber öffentlich (Titel und Adresse kennt jeder Besucher); `path` – fremd und nicht öffentlich: nur die
 * Adresse, unter der gezählt wurde.
 */
export type VisitScope = (pageId: number) => 'open' | 'named' | 'path';

export interface VisitSummary {
  range: VisitRange;
  /** Je Tag oder – bei zwölf Monaten – je Monat */
  unit: 'day' | 'month';
  hasData: boolean;
  /** Besucher, die in den letzten fünf Minuten eine Seite aufgerufen haben */
  online: number;
  totals: VisitTotals;
  previous: VisitTotals;
  series: VisitPoint[];
  pages: VisitPageRow[];
  /** Mit welcher Seite Besuche begonnen haben */
  entries: VisitPageRow[];
  sources: { source: string; visitors: number }[];
  campaigns: VisitCount[];
  devices: VisitCount[];
  browsers: VisitCount[];
  systems: VisitCount[];
  languages: VisitCount[];
  events: VisitCount[];
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Tag in der Zeit des Servers – „heute“ soll für die Redaktion heute sein, nicht UTC */
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Kurzer, druckbarer Text – oder leer. Ohne spitze Klammern: Das Backend zeigt Werte zwar nur als Text, aber was von
 *  fremden Websites kommt, soll auch keinem anderen Programm als HTML gefährlich werden können. */
const label = (raw: unknown, max: number) => {
  const text = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  return text && text.length <= max && !CONTROL.test(text) && !/[<>]/.test(text) ? text : '';
};

export function browserOf(ua: string): string {
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Andere';
}
export function systemOf(ua: string): string {
  if (/Windows/.test(ua)) return 'Windows';
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Andere';
}
export function deviceOf(ua: string, width?: number): string {
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) return width < 768 ? 'Smartphone' : width < 1100 ? 'Tablet' : 'Computer';
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'Tablet';
  return /Mobi|iPhone|iPod|Android/.test(ua) ? 'Smartphone' : 'Computer';
}

export class VisitService {
  private today = '';
  private salt = '';

  constructor(
    private db: Database.Database,
    /** Welche veröffentlichte Seite liegt unter dieser Adresse? */
    private pageAt: (path: string) => number | null,
    /** Heutiger Titel und heutige Adresse einer Seite – null, wenn es sie nicht mehr gibt */
    private describe: (pageId: number) => { title: string; path: string } | null,
  ) {}

  /** Neuer Tag: frischer Zufallswert, die Fingerabdrücke von gestern verschwinden, sehr alte Zahlen auch */
  private rollover(now: Date) {
    const day = dayOf(now);
    if (day === this.today) return;
    this.db.prepare('DELETE FROM visit_seen WHERE day <> ?').run(day);
    this.db.prepare('DELETE FROM visit_salt WHERE day <> ?').run(day);
    const cutoff = dayOf(new Date(now.getFullYear(), now.getMonth() - KEEP_MONTHS, 1));
    this.db.prepare('DELETE FROM visit_pages WHERE day < ?').run(cutoff);
    this.db.prepare('DELETE FROM visit_facts WHERE day < ?').run(cutoff);
    this.db.prepare('INSERT OR IGNORE INTO visit_salt (day, salt) VALUES (?, ?)').run(day, crypto.randomBytes(24).toString('hex'));
    this.salt = (this.db.prepare('SELECT salt FROM visit_salt WHERE day = ?').get(day) as { salt: string }).salt;
    this.today = day;
  }

  private visitor(input: { ip: string; userAgent: string }) {
    return crypto.createHash('sha256').update(`${this.salt}|${input.ip}|${input.userAgent}`).digest('hex').slice(0, 32);
  }

  /** Zählt einen Wert für heute – ab zu vielen verschiedenen Werten einer Art in die Sammelzeile */
  private count(kind: VisitFact, value: string) {
    const day = this.today;
    if (!this.db.prepare('SELECT 1 FROM visit_facts WHERE day = ? AND kind = ? AND value = ?').get(day, kind, value)) {
      const n = (this.db.prepare('SELECT COUNT(*) AS n FROM visit_facts WHERE day = ? AND kind = ?').get(day, kind) as { n: number }).n;
      if (n >= MAX_FACTS) value = VISITS_OTHER;
    }
    this.db.prepare('INSERT INTO visit_facts (day, kind, value, count) VALUES (?, ?, ?, 1) ON CONFLICT (day, kind, value) DO UPDATE SET count = count + 1').run(day, kind, value);
  }

  /** Zählt einen Seitenaufruf. false, wenn er nicht gezählt wurde (Suchmaschine, unbrauchbare Angaben). */
  record(input: VisitInput, now = new Date()): boolean {
    if (!input.userAgent || BOTS.test(input.userAgent)) return false;
    if (typeof input.path !== 'string' || !input.path.startsWith('/') || input.path.length > 300) return false;
    let path = normalizePath(input.path.split('#')[0] ?? '/');
    if (CONTROL.test(path)) return false;
    this.rollover(now);
    const day = this.today;
    const at = now.getTime();
    const pageId = this.pageAt(path);
    let source = (input.source ?? '').toLowerCase().replace(/^www\./, '');
    if (!/^[a-z0-9.-]{1,100}$/.test(source)) source = '';

    return this.db.transaction(() => {
      if (pageId === null && !this.db.prepare('SELECT 1 FROM visit_pages WHERE day = ? AND path = ?').get(day, path)) {
        const unknown = (this.db.prepare('SELECT COUNT(*) AS n FROM visit_pages WHERE day = ? AND page_id IS NULL').get(day) as { n: number }).n;
        if (unknown >= MAX_UNKNOWN_PATHS) path = VISITS_OTHER;
      }
      const visitor = this.visitor(input);
      const newOnPage = this.db.prepare('INSERT OR IGNORE INTO visit_seen (day, visitor, path, hits, last_at) VALUES (?, ?, ?, 1, ?)').run(day, visitor, path, at).changes > 0;
      // Die leere Adresse steht für den Besuch als Ganzes: wie viele Seiten, wann zuletzt
      const visit = this.db.prepare("SELECT hits, last_at AS lastAt, known FROM visit_seen WHERE day = ? AND visitor = ? AND path = ''").get(day, visitor) as
        | { hits: number; lastAt: number; known: number }
        | undefined;
      let bounce = 0;
      let seconds = 0;
      if (!visit) {
        this.db.prepare("INSERT INTO visit_seen (day, visitor, path, hits, last_at, known) VALUES (?, ?, '', 1, ?, 1)").run(day, visitor, at);
        bounce = 1;
      } else {
        this.db.prepare("UPDATE visit_seen SET hits = hits + 1, last_at = ?, known = 1 WHERE day = ? AND visitor = ? AND path = ''").run(at, day, visitor);
        // Mit der zweiten Seite ist es kein Besuch mit nur einer Seite mehr
        if (visit.hits === 1) bounce = -1;
        const gap = at - visit.lastAt;
        // lastAt 0 = vor der Erweiterung gezählt, die Zeit des ersten Aufrufs ist nicht bekannt
        if (visit.lastAt > 0 && gap > 0 && gap < PAUSE_MS) seconds = Math.round(gap / 1000);
      }
      this.db
        .prepare(
          `INSERT INTO visit_pages (day, path, page_id, views, visitors) VALUES (?, ?, ?, 1, ?)
           ON CONFLICT (day, path) DO UPDATE SET views = views + 1, visitors = visitors + excluded.visitors, page_id = COALESCE(excluded.page_id, page_id)`,
        )
        .run(day, path, pageId, newOnPage ? 1 : 0);
      this.db
        .prepare(
          `INSERT INTO visit_days (day, views, visitors, bounces, duration) VALUES (?, 1, ?, ?, 0)
           ON CONFLICT (day) DO UPDATE SET views = views + 1, visitors = visitors + excluded.visitors, bounces = MAX(0, bounces + ?), duration = duration + ?`,
        )
        .run(day, visit ? 0 : 1, Math.max(0, bounce), bounce, seconds);
      if (!visit) {
        // Woher jemand kam, zählt einmal: beim ersten Aufruf des Tages
        this.count('source', source);
        this.count('entry', path);
        const campaign = label(input.campaign, 80);
        if (campaign) this.count('campaign', campaign);
      }
      // Womit jemand kommt, zählt ebenfalls einmal – auch nachträglich für Besucher, die schon vor der Erweiterung gezählt wurden
      if (!visit || !visit.known) {
        this.count('device', deviceOf(input.userAgent, input.width));
        this.count('browser', browserOf(input.userAgent));
        this.count('os', systemOf(input.userAgent));
        const lang = /^[a-z]{2,3}(?=$|[-_,;])/i.exec(input.language ?? '')?.[0].toLowerCase();
        if (lang) this.count('lang', lang);
      }
      return true;
    })();
  }

  /** Zählt ein Ereignis, das die Website meldet – etwa „Formular abgeschickt“ oder ein heruntergeladenes Dokument */
  event(input: { name: string; ip: string; userAgent: string }, now = new Date()): boolean {
    if (!input.userAgent || BOTS.test(input.userAgent)) return false;
    const name = label(input.name, 80);
    if (!name) return false;
    this.rollover(now);
    this.db.transaction(() => this.count('event', name))();
    return true;
  }

  summary(range: VisitRange, now = new Date(), scope: VisitScope = () => 'open'): VisitSummary {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const months = range === '12m';
    // Zwölf Monate: ab dem Ersten des Monats vor elf Monaten – sonst die letzten n Tage einschließlich heute
    const from = months ? new Date(today.getFullYear(), today.getMonth() - 11, 1) : addDays(today, -(Number.parseInt(range, 10) - 1));
    const before = months ? new Date(from.getFullYear() - 1, from.getMonth(), 1) : addDays(from, -Number.parseInt(range, 10));
    const [a, b, c] = [dayOf(before), dayOf(from), dayOf(today)];
    const sum = (lo: string, hi: string, inclusive: boolean) =>
      this.db
        .prepare(
          `SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(visitors), 0) AS visitors, COALESCE(SUM(bounces), 0) AS bounces, COALESCE(SUM(duration), 0) AS duration
           FROM visit_days WHERE day >= ? AND day ${inclusive ? '<=' : '<'} ?`,
        )
        .get(lo, hi) as VisitTotals;

    const rows = this.db.prepare('SELECT day, views, visitors FROM visit_days WHERE day >= ? AND day <= ?').all(b, c) as { day: string; views: number; visitors: number }[];
    const byKey = new Map<string, VisitPoint>();
    const key = (day: string) => (months ? day.slice(0, 7) : day);
    for (const r of rows) {
      const p = byKey.get(key(r.day)) ?? { date: key(r.day), views: 0, visitors: 0 };
      p.views += r.views;
      p.visitors += r.visitors;
      byKey.set(p.date, p);
    }
    const series: VisitPoint[] = [];
    const at = (date: string) => byKey.get(date) ?? { date, views: 0, visitors: 0 };
    if (months) for (let i = 0; i < 12; i++) series.push(at(dayOf(new Date(from.getFullYear(), from.getMonth() + i, 1)).slice(0, 7)));
    else for (let d = from; d <= today; d = addDays(d, 1)) series.push(at(dayOf(d)));

    // Eine umbenannte oder verschobene Seite bleibt eine Zeile: gruppiert wird nach der Seite, nicht nach der Adresse
    const pages = (
      this.db
        .prepare(
          `SELECT MAX(path) AS path, page_id AS pageId, SUM(views) AS views, SUM(visitors) AS visitors FROM visit_pages
           WHERE day >= ? AND day <= ? GROUP BY CASE WHEN page_id IS NULL THEN path ELSE 'p' || page_id END ORDER BY views DESC, path LIMIT 50`,
        )
        .all(b, c) as { path: string; pageId: number | null; views: number; visitors: number }[]
    ).map((r) => {
      const page = r.pageId === null ? null : this.describe(r.pageId);
      const see = page ? scope(r.pageId!) : 'path';
      // Ohne Einblick bleibt die Adresse, unter der Besucher die Seite kannten – nicht ihr heutiger Titel und Pfad
      if (see === 'path') return { path: r.path, pageId: null, title: null, views: r.views, visitors: r.visitors };
      return { path: page!.path, pageId: see === 'open' ? r.pageId : null, title: page!.title, views: r.views, visitors: r.visitors };
    });
    const facts = (kind: VisitFact, limit = 10) =>
      this.db
        .prepare('SELECT value, SUM(count) AS count FROM visit_facts WHERE day >= ? AND day <= ? AND kind = ? GROUP BY value ORDER BY count DESC, value LIMIT ?')
        .all(b, c, kind, limit) as VisitCount[];
    const entries = facts('entry').map((f) => {
      const pageId = f.value === VISITS_OTHER ? null : this.pageAt(f.value);
      const page = pageId === null ? null : this.describe(pageId);
      const see = page ? scope(pageId!) : 'path';
      return { path: f.value, pageId: see === 'open' ? pageId : null, title: see === 'path' ? null : page!.title, views: f.count, visitors: f.count };
    });

    return {
      range,
      unit: months ? 'month' : 'day',
      hasData: !!this.db.prepare('SELECT 1 FROM visit_days LIMIT 1').get(),
      online: (this.db.prepare("SELECT COUNT(*) AS n FROM visit_seen WHERE day = ? AND path = '' AND last_at >= ?").get(dayOf(now), now.getTime() - ONLINE_MS) as { n: number }).n,
      totals: sum(b, c, true),
      previous: sum(a, b, false),
      series,
      pages,
      entries,
      sources: facts('source', 15).map((f) => ({ source: f.value, visitors: f.count })),
      campaigns: facts('campaign'),
      devices: facts('device'),
      browsers: facts('browser'),
      systems: facts('os'),
      languages: facts('lang'),
      events: facts('event', 20),
    };
  }
}
