import { createHash } from 'node:crypto';
import type { ExtensionContext } from '@elysium/server/extension';

/**
 * Umstellung auf Formulare als eigene Einträge (Version 2.0)
 *
 * Bis 1.x standen die Felder eines Formulars direkt im Element „Formular“ (`fields`, `submitLabel`, `success`). Seit 2.0
 * ist ein Formular ein Datensatz (Typ „formular-vorlage“), und das Element zeigt mit `form` darauf. Diese Umstellung
 * läuft bei jedem Start (und nach jedem Veröffentlichen einer Seite) und tut nur etwas, wo noch alte Elemente stehen:
 *
 *  - Je altem Element entsteht ein Formular. Was live war, ist es danach auch – als veröffentlichter Stand des
 *    Formulars; was nur im Arbeitsstand der Seite stand (noch nicht veröffentlichte Änderungen), wird zum Arbeitsstand
 *    des Formulars. So geht nichts live, was vorher nicht live war, und nichts Liveliches verschwindet.
 *  - Arbeitsstand der Seite (`content_elements`) und ihr veröffentlichter Stand (die eingefrorene Version) bekommen
 *    beide `form`. Für den veröffentlichten Stand entsteht eine neue Version aus der bisherigen – nie aus dem
 *    Arbeitsstand, sonst gingen unveröffentlichte Änderungen mit live. „Änderungen offen“ bleibt, wie es war.
 *  - Übersetzungen: Weichen übersetzte Bezeichnungen oder Texte ab, bekommt die Sprache ein eigenes Formular
 *    („Kontakt (English)“), das die Übersetzung des Elements auswählt – Datensätze selbst haben keine Übersetzungen.
 *  - Globale Blöcke und Vorlagen werden genauso umgestellt (Vorlagen als Entwurf: Sie sind nirgends live).
 *  - Alte Einsendungen bekommen das Formular ihres Elements, solange es das Element noch gibt.
 *
 * Schlägt die Umstellung einer Seite fehl, bleibt diese Seite unverändert (eine Transaktion je Seite) und es geht mit
 * der nächsten weiter; alte Elemente funktionieren beim Absenden weiterhin (siehe formOf in index.ts).
 */

export const ELEMENT_TYPE = 'formular';
export const FORM_TYPE = 'formular-vorlage';
const LEGACY_KEYS = ['fields', 'submitLabel', 'success'] as const;

type Data = Record<string, unknown>;
interface Content {
  fields: Data[];
  submitLabel: string;
  success: string;
}
interface SnapshotElement {
  id: number;
  type: string;
  data: Data;
  hidden?: boolean;
  settings?: { blockId?: number } & Data;
  translations?: Record<string, Data>;
}
/** Formulare eines Elements: für die Standardsprache und je Übersetzung (null = kein Formular, z. B. ohne Felder) */
interface Assigned {
  base: number | null;
  langs: Map<string, number | null>;
}

const isObject = (v: unknown): v is Data => !!v && typeof v === 'object' && !Array.isArray(v);
const parse = <T>(json: string | null | undefined, fallback: T): T => {
  try {
    return json ? (JSON.parse(json) as T) : fallback;
  } catch {
    return fallback;
  }
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** JSON mit sortierten Schlüsseln – zum Vergleichen, egal in welcher Reihenfolge die Schlüssel gespeichert sind */
const canon = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : isObject(v)
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
          .join(',')}}`
      : JSON.stringify(v ?? null);
/** Zeitfenster eines Elements (Einstellungen „sichtbar ab/bis“) */
const inWindow = (settings: Data | undefined) => {
  const from = typeof settings?.visibleFrom === 'string' ? Date.parse(settings.visibleFrom) : NaN;
  const until = typeof settings?.visibleUntil === 'string' ? Date.parse(settings.visibleUntil) : NaN;
  return !(from > Date.now()) && !(until < Date.now());
};
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

/** Alte Form: Felder stehen im Element, ein Verweis auf ein Formular fehlt */
export const isLegacy = (data: unknown): boolean => isObject(data) && Array.isArray(data.fields) && data.form === undefined;

/** Inhalt eines alten Elements fürs Formular – ohne Felder kein Formular */
function contentOf(data: Data): Content | null {
  const fields = (data.fields as unknown[]).filter(isObject).map((f) => ({ ...(typeof f._uid === 'string' ? { _uid: f._uid } : {}), label: f.label, type: f.type, required: f.required === true }));
  return fields.length ? { fields, submitLabel: str(data.submitLabel), success: str(data.success) } : null;
}
/** Gleicher Inhalt? (ohne die internen IDs der Repeater-Einträge) */
const same = (a: Content | null, b: Content | null) => {
  const plain = (c: Content | null) => (c ? JSON.stringify({ ...c, fields: c.fields.map(({ _uid: _ignored, ...f }) => f) }) : 'null');
  return plain(a) === plain(b);
};
/** Element-Daten in neuer Form: ohne eigene Felder, mit Verweis aufs Formular */
function withForm(data: Data, form: number | null): Data {
  const out: Data = {};
  for (const [k, v] of Object.entries(data)) if (!(LEGACY_KEYS as readonly string[]).includes(k)) out[k] = v;
  out.form = form;
  return out;
}

/** Namen, die noch kein Formular hat – bei Gleichstand mit dem Titel der Seite (bzw. Vorlage) dahinter */
function namer(ctx: ExtensionContext) {
  const taken = new Set(ctx.content.records.list(FORM_TYPE).map((r) => str(r.data.name).trim().toLowerCase()));
  return (base: string, where: string): string => {
    const candidates = [base, `${base} – ${where}`];
    for (let n = 2; candidates.length < 50; n++) candidates.push(`${base} – ${where} (${n})`);
    const name = candidates.map((c) => c.slice(0, 120)).find((c) => !taken.has(c.toLowerCase())) ?? base.slice(0, 120);
    taken.add(name.toLowerCase());
    return name;
  };
}

/**
 * Exportdatei aus Version 1.x (noch ungeprüft): Formulare mit Feldern im Element werden zu Datensätzen in der Datei,
 * die das Element auswählt – der Import legt sie dann an und schreibt die IDs um, wie bei allen Datensätzen.
 * Veröffentlicht wird, was auf einer veröffentlichten Seite stand (Übersetzungen nur mit veröffentlichter Übersetzung
 * der Seite); der Import entscheidet wie sonst auch, ob es veröffentlicht ankommt.
 */
export function convertBundle(ctx: ExtensionContext, bundle: Record<string, unknown>): Record<string, unknown> {
  if (!ctx.content.contentTypes.list().some((t) => t.key === FORM_TYPE && t.kind === 'record')) return bundle;
  if (!Array.isArray(bundle.pages)) return bundle;
  const records: unknown[] = Array.isArray(bundle.records) ? [...bundle.records] : [];
  let next = Math.max(0, ...records.map((r) => (isObject(r) && typeof r.id === 'number' ? r.id : 0))) + 1;
  const languages = new Map(ctx.content.translations.languages().map((l) => [l.code, l.name]));
  for (const l of Array.isArray(bundle.languages) ? bundle.languages.filter(isObject) : []) if (str(l.code) && str(l.name)) languages.set(str(l.code), str(l.name));
  const nameFor = namer(ctx);
  const add = (name: string, content: Content, live: boolean) => {
    const id = next++;
    const data = { name, ...content };
    records.push({ id, type: FORM_TYPE, data, publishedData: live ? data : null, status: live ? 'published' : 'draft' });
    return id;
  };
  let changed = false;
  const pages = bundle.pages.map((p) => {
    if (!isObject(p) || !Array.isArray(p.elements)) return p;
    const title = str(p.title).trim() || 'Seite';
    const published = p.status === 'published';
    const liveLangs = new Set((Array.isArray(p.translations) ? p.translations.filter(isObject) : []).filter((t) => t.status === 'published').map((t) => str(t.lang)));
    const elements = p.elements.map((e) => {
      if (!isObject(e) || e.type !== ELEMENT_TYPE) return e;
      const data = isObject(e.data) ? e.data : {};
      const translations = Array.isArray(e.translations) ? e.translations.filter(isObject) : [];
      if (!isLegacy(data) && !translations.some((t) => isLegacy(t.data))) return e;
      changed = true;
      const live = published && e.hidden !== true;
      const base = isLegacy(data) ? contentOf(data) : null;
      const name = nameFor(str(data.headline).trim() || `Formular – ${title}`, title);
      const baseId = base ? add(name, base, live) : null;
      return {
        ...e,
        data: isLegacy(data) ? withForm(data, baseId) : data,
        translations: translations.map((t) => {
          if (!isObject(t.data) || !isLegacy(t.data)) return t;
          const lang = str(t.lang);
          const own = contentOf(t.data);
          const id = !own ? null : same(own, base) ? baseId : add(nameFor(`${name} (${languages.get(lang) ?? lang})`, name), own, live && liveLangs.has(lang));
          return { ...t, data: withForm(t.data, id) };
        }),
      };
    });
    return { ...p, elements };
  });
  return changed ? { ...bundle, pages, records } : bundle;
}

export function convertForms(ctx: ExtensionContext, opts: { pageId?: number } = {}): { converted: number; failed: number } {
  const result = { converted: 0, failed: 0 };
  // Nur mit eingeschalteter Extension: Sonst gibt es den Typ für die Formulare nicht
  if (!ctx.content.contentTypes.list().some((t) => t.key === FORM_TYPE && t.kind === 'record')) return result;
  const db = ctx.db;
  const reachableCache = new Map<number, boolean>();
  /** Konnten Besucher die Seite bisher sehen? (veröffentlicht, im Zeitfenster, übergeordnete Seiten auch) */
  const reachable = (pageId: number) => {
    if (!reachableCache.has(pageId)) reachableCache.set(pageId, ctx.content.elements.isPublic(pageId));
    return reachableCache.get(pageId)!;
  };
  const languages = new Map(ctx.content.translations.languages().map((l) => [l.code, l.name]));
  const nameFor = namer(ctx);

  /**
   * Ein Formular anlegen. `live`: was bisher veröffentlicht war (wird veröffentlicht), `draft`: was im Arbeitsstand
   * stand (bleibt Arbeitsstand des Formulars). Ohne beides kein Formular.
   */
  function makeForm(name: string, live: Content | null, draft: Content | null): number | null {
    if (live) {
      const rec = ctx.content.records.create(FORM_TYPE, { name, ...live }, { publish: true });
      if (draft && !same(draft, live)) ctx.content.records.update(rec.id, { name, ...draft });
      return rec.id;
    }
    return draft ? ctx.content.records.create(FORM_TYPE, { name, ...draft }).id : null;
  }

  /**
   * Formulare für ein Element anlegen. `live`/`work`: veröffentlichter bzw. Arbeitsstand (Daten und Übersetzungen,
   * jeweils nur, wenn sie noch alt sind); `isLive`: steht das Element auf einer veröffentlichten Seite?
   */
  function assign(
    name: string,
    isLive: boolean,
    live: { data: Data | null; translations: Record<string, Data> },
    work: { data: Data | null; translations: Record<string, Data> },
  ): Assigned {
    const liveBase = live.data && isLegacy(live.data) ? contentOf(live.data) : null;
    const workBase = work.data && isLegacy(work.data) ? contentOf(work.data) : null;
    const slot = (l: Content | null, w: Content | null) => {
      const pub = isLive ? l : null;
      return { pub, draft: w ?? (pub ? null : l) };
    };
    const main = slot(liveBase, workBase);
    const base = makeForm(name, main.pub, main.draft);
    const langs = new Map<string, number | null>();
    for (const lang of new Set([...Object.keys(live.translations), ...Object.keys(work.translations)])) {
      const lt = live.translations[lang];
      const wt = work.translations[lang];
      const l = lt && isLegacy(lt) ? contentOf(lt) : null;
      const w = wt && isLegacy(wt) ? contentOf(wt) : null;
      // Nichts übersetzt (oder genau wie das Original): dasselbe Formular
      if ((!l || same(l, liveBase)) && (!w || same(w, workBase ?? liveBase))) {
        langs.set(lang, base);
        continue;
      }
      // Nur was als Übersetzung live war, wird veröffentlicht – eine nie veröffentlichte Übersetzung bleibt Entwurf
      const own = lt ? slot(l ?? liveBase, w ?? (l ? null : workBase)) : { pub: null, draft: w ?? workBase ?? liveBase };
      langs.set(lang, makeForm(nameFor(`${name} (${languages.get(lang) ?? lang})`, name), own.pub, own.draft));
    }
    return { base, langs };
  }

  // ---------------------------------------------------------------- Globale Blöcke
  // Elemente, die auf einen Block zeigen, bekommen dessen Formulare (sonst entstünde je Seite ein eigenes)
  const blockForms = new Map<number, Assigned>();
  const blocks = db.prepare('SELECT id, name, data, translations FROM blocks WHERE type_key = ?').all(ELEMENT_TYPE) as { id: number; name: string; data: string; translations: string }[];
  for (const b of blocks) {
    const data = parse<Data>(b.data, {});
    const translations = parse<Record<string, Data>>(b.translations, {});
    if (!isLegacy(data) && !Object.values(translations).some(isLegacy)) {
      if (typeof data.form === 'number') {
        const langs = new Map(Object.entries(translations).map(([lang, t]) => [lang, typeof t.form === 'number' ? t.form : null]));
        blockForms.set(b.id, { base: data.form, langs });
      }
      continue;
    }
    // Nach dem Veröffentlichen einer einzelnen Seite nur nachschlagen – umgestellt wird beim Start
    if (opts.pageId !== undefined) continue;
    try {
      db.transaction(() => {
        // Ein Block ist überall dort live, wo eine veröffentlichte Seite ihn verwendet
        // Live ist der Block, wo die veröffentlichte Fassung einer für Besucher erreichbaren Seite ihn zeigt
        const used = (
          db
            .prepare(
              `SELECT p.id AS page_id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE v.snapshot LIKE '%"blockId"%'`,
            )
            .all() as { page_id: number; snapshot: string }[]
        ).some((r) => {
          const { elements } = JSON.parse(r.snapshot) as { elements?: { hidden?: unknown; settings?: { blockId?: unknown } }[] };
          return (elements ?? []).some((e) => e.settings?.blockId === b.id && !e.hidden) && reachable(r.page_id);
        });
        const name = nameFor(str(data.headline).trim() || `Formular – ${b.name}`, b.name);
        const forms = assign(name, used, { data: used ? data : null, translations: used ? translations : {} }, { data, translations });
        const nextTr: Record<string, Data> = {};
        for (const [lang, t] of Object.entries(translations)) nextTr[lang] = isLegacy(t) ? withForm(t, forms.langs.has(lang) ? forms.langs.get(lang)! : forms.base) : t;
        db.prepare('UPDATE blocks SET data = ?, translations = ? WHERE id = ?').run(JSON.stringify(isLegacy(data) ? withForm(data, forms.base) : data), JSON.stringify(nextTr), b.id);
        blockForms.set(b.id, forms);
      })();
      result.converted++;
    } catch (err) {
      result.failed++;
      ctx.log.warn({ err, block: b.id }, 'Formulare: Globaler Block ließ sich nicht umstellen – er funktioniert weiter wie bisher');
    }
  }

  // ---------------------------------------------------------------- Seiten: Arbeitsstand und veröffentlichter Stand
  interface WorkRow {
    id: number;
    page_id: number;
    data: string;
    settings: string;
  }
  interface TrRow {
    element_id: number;
    lang: string;
    data: string;
    source_hash: string | null;
  }
  const pageFilter = opts.pageId === undefined ? '' : ' AND page_id = ?';
  const pageArgs = opts.pageId === undefined ? [] : [opts.pageId];
  const workRows = db.prepare(`SELECT id, page_id, data, settings FROM content_elements WHERE type_key = ?${pageFilter}`).all(ELEMENT_TYPE, ...pageArgs) as WorkRow[];
  const trRows = workRows.length
    ? (db.prepare(`SELECT element_id, lang, data, source_hash FROM element_translations WHERE element_id IN (${workRows.map(() => '?').join(',')})`).all(...workRows.map((r) => r.id)) as TrRow[])
    : [];
  const trOf = new Map<number, TrRow[]>();
  for (const t of trRows) trOf.set(t.element_id, [...(trOf.get(t.element_id) ?? []), t]);
  const liveRows = db
    .prepare(
      `SELECT p.id AS page_id, v.id AS version_id, v.snapshot FROM pages p JOIN page_versions v ON v.id = p.live_version_id
       WHERE v.snapshot LIKE '%"type":"formular"%'${opts.pageId === undefined ? '' : ' AND p.id = ?'}`,
    )
    .all(...pageArgs) as { page_id: number; version_id: number; snapshot: string }[];
  const liveOf = new Map(liveRows.map((r) => [r.page_id, r]));

  const pending = new Set<number>();
  for (const r of workRows) if (isLegacy(parse(r.data, {})) || (trOf.get(r.id) ?? []).some((t) => isLegacy(parse(t.data, {})))) pending.add(r.page_id);
  for (const r of liveRows) {
    const snap = parse<{ elements?: SnapshotElement[] }>(r.snapshot, {});
    if ((snap.elements ?? []).some((e) => e.type === ELEMENT_TYPE && (isLegacy(e.data) || Object.values(e.translations ?? {}).some(isLegacy)))) pending.add(r.page_id);
  }

  for (const pageId of pending) {
    try {
      const converted = db.transaction(() => convertPage(pageId))();
      result.converted += converted;
    } catch (err) {
      result.failed++;
      ctx.log.warn({ err, pageId }, 'Formulare: Formular auf dieser Seite ließ sich nicht umstellen – es funktioniert weiter wie bisher');
    }
  }

  /**
   * Hatte das Element schon ein Formular (live oder in einer früheren Version der Seite) und zeigt der alte Stand
   * inhaltlich genau dessen veröffentlichten Inhalt? Dann dasselbe Formular nehmen statt ein zweites anzulegen – etwa,
   * wenn jemand eine ältere Fassung der Seite wiederherstellt und veröffentlicht.
   */
  function reuseKnown(pageId: number, id: number, l: SnapshotElement | undefined, wData: Data | null, wTr: Map<string, { data: Data }>): Assigned | undefined {
    const formOf = (data: Data | undefined) => (data && typeof data.form === 'number' ? data.form : null);
    let known = l && formOf(l.data) !== null ? l : undefined;
    if (!known) {
      const older = db.prepare('SELECT snapshot FROM page_versions WHERE page_id = ? ORDER BY number DESC LIMIT 50').all(pageId) as { snapshot: string }[];
      for (const v of older) {
        known = parse<{ elements?: SnapshotElement[] }>(v.snapshot, {}).elements?.find((e) => e.id === id && formOf(e.data) !== null);
        if (known) break;
      }
    }
    if (!known) return undefined;
    const publishedContent = (form: number | null) => {
      const rec = form === null ? null : ctx.content.records.published(form);
      return rec && rec.type === FORM_TYPE && Array.isArray(rec.data.fields) ? contentOf(rec.data) : null;
    };
    const base = formOf(known.data);
    const langs = new Map<string, number | null>();
    for (const [lang, t] of Object.entries(known.translations ?? {})) langs.set(lang, formOf(t) ?? base);
    const formFor = (lang: string) => (langs.has(lang) ? langs.get(lang)! : base);
    const matches = (data: Data | null | undefined, form: number | null) => !data || !isLegacy(data) || same(contentOf(data), publishedContent(form));
    if (!matches(wData, base) || (l && !matches(l.data, base))) return undefined;
    for (const [lang, t] of wTr) if (!matches(t.data, formFor(lang))) return undefined;
    for (const [lang, t] of Object.entries(l?.translations ?? {})) if (!matches(t, formFor(lang))) return undefined;
    return { base, langs };
  }

  function convertPage(pageId: number): number {
    const page = ctx.content.pages.get(pageId);
    if (!page) return 0;
    // Live heißt: Besucher konnten die Seite bisher sehen (veröffentlicht, im Zeitfenster, übergeordnete Seiten auch)
    const isPublished = reachable(pageId);
    const work = new Map(workRows.filter((r) => r.page_id === pageId).map((r) => [r.id, r]));
    const liveRow = liveOf.get(pageId);
    const snapshot = liveRow ? parse<{ elements?: SnapshotElement[] }>(liveRow.snapshot, {}) : null;
    const live = new Map((snapshot?.elements ?? []).filter((e) => e.type === ELEMENT_TYPE).map((e) => [e.id, e]));
    let converted = 0;
    let liveChanged = false;

    for (const id of new Set([...work.keys(), ...live.keys()])) {
      const w = work.get(id);
      const l = live.get(id);
      const wData = w ? parse<Data>(w.data, {}) : null;
      const wTr = new Map((trOf.get(id) ?? []).map((t) => [t.lang, { row: t, data: parse<Data>(t.data, {}) }]));
      const lTr = l?.translations ?? {};
      const legacyWork = !!wData && (isLegacy(wData) || [...wTr.values()].some((t) => isLegacy(t.data)));
      const legacyLive = !!l && (isLegacy(l.data) || Object.values(lTr).some(isLegacy));
      if (!legacyWork && !legacyLive) continue;

      const blockId = parse<{ blockId?: unknown }>(w?.settings, {}).blockId ?? l?.settings?.blockId;
      let forms = typeof blockId === 'number' ? blockForms.get(blockId) : undefined;
      if (!forms) forms = reuseKnown(pageId, id, l, wData, wTr);
      if (!forms) {
        const isLive = isPublished && !!l && !l.hidden && inWindow(l.settings);
        const source = (isLive ? l?.data : (wData ?? l?.data)) ?? {};
        forms = assign(
          nameFor(str(source.headline).trim() || `Formular – ${page.title}`, page.title),
          isLive,
          { data: l?.data ?? null, translations: lTr },
          { data: wData, translations: Object.fromEntries([...wTr].map(([lang, t]) => [lang, t.data])) },
        );
      }
      const formFor = (lang: string) => (forms.langs.has(lang) ? forms.langs.get(lang)! : forms.base);

      // Arbeitsstand – ohne „zuletzt bearbeitet“ zu ändern: Inhaltlich hat sich nichts geändert
      if (w && wData) {
        const before = w.data;
        const next = isLegacy(wData) ? JSON.stringify(withForm(wData, forms.base)) : before;
        if (next !== before) db.prepare('UPDATE content_elements SET data = ? WHERE id = ?').run(next, id);
        for (const [lang, t] of wTr) {
          const data = isLegacy(t.data) ? JSON.stringify(withForm(t.data, formFor(lang))) : t.row.data;
          // Übersetzungen, die zum Original passten, passen auch zum umgestellten Original (sonst hießen sie „Original geändert“)
          const hash = t.row.source_hash && t.row.source_hash === sha1(before) ? sha1(next) : t.row.source_hash;
          if (data !== t.row.data || hash !== t.row.source_hash) db.prepare('UPDATE element_translations SET data = ?, source_hash = ? WHERE element_id = ? AND lang = ?').run(data, hash, id, lang);
        }
      }
      // Veröffentlichter Stand
      if (l && legacyLive) {
        if (isLegacy(l.data)) l.data = withForm(l.data, forms.base);
        for (const [lang, t] of Object.entries(lTr)) if (isLegacy(t)) lTr[lang] = withForm(t, formFor(lang));
        liveChanged = true;
      }
      // Alte Einsendungen dieses Elements gehören jetzt zu seinem Formular
      if (forms.base) {
        const name = ctx.content.records.get(forms.base)?.data.name;
        db.prepare("UPDATE ext_forms_submissions SET form_id = ?, form_name = ? WHERE element_id = ? AND (form_id IS NULL OR form_id = 0) AND form_name = ''").run(forms.base, str(name), id);
      }
      converted++;
    }

    if (liveChanged && liveRow && snapshot) {
      const number = ((db.prepare('SELECT MAX(number) AS n FROM page_versions WHERE page_id = ?').get(pageId) as { n: number | null }).n ?? 0) + 1;
      const res = db
        .prepare("INSERT INTO page_versions (page_id, number, kind, note, snapshot, element_count, created_by, created_at) VALUES (?, ?, 'publish', ?, ?, ?, NULL, ?)")
        .run(pageId, number, 'Formular in den Bereich „Formulare“ übernommen', JSON.stringify(snapshot), snapshot.elements?.length ?? 0, new Date().toISOString());
      db.prepare('UPDATE pages SET live_version_id = ? WHERE id = ?').run(Number(res.lastInsertRowid), pageId);
    }
    // Was im Arbeitsstand offen war, steckt jetzt im Formular: Gleicht der Arbeitsstand der veröffentlichten Fassung,
    // hat die Seite nichts mehr offen (sonst stünde „Änderungen offen“ da, und Veröffentlichen änderte nichts)
    if (converted && liveRow) {
      const live = snapshot ?? parse<{ elements?: SnapshotElement[] }>(liveRow.snapshot, {});
      if (canon(workingSnapshot(pageId)) === canon({ elements: live.elements ?? [] })) db.prepare('UPDATE pages SET content_changed = 0 WHERE id = ?').run(pageId);
    }
    return converted;
  }

  /** Arbeitsstand einer Seite in der Form einer Version (wie der Kern ihn beim Veröffentlichen einfriert) */
  function workingSnapshot(pageId: number) {
    const rows = db.prepare('SELECT id, type_key, data, hidden, settings FROM content_elements WHERE page_id = ? ORDER BY sorting, id').all(pageId) as {
      id: number;
      type_key: string;
      data: string;
      hidden: number;
      settings: string;
    }[];
    const tr = new Map<number, Record<string, Data>>();
    if (rows.length) {
      const trRows = db.prepare(`SELECT element_id, lang, data FROM element_translations WHERE element_id IN (${rows.map(() => '?').join(',')})`).all(...rows.map((r) => r.id)) as {
        element_id: number;
        lang: string;
        data: string;
      }[];
      for (const t of trRows) tr.set(t.element_id, { ...(tr.get(t.element_id) ?? {}), [t.lang]: parse<Data>(t.data, {}) });
    }
    return {
      elements: rows.map((r, i) => ({ id: r.id, type: r.type_key, sorting: i, data: parse<Data>(r.data, {}), hidden: !!r.hidden, settings: parse<Data>(r.settings, {}), translations: tr.get(r.id) ?? {} })),
    };
  }

  // ---------------------------------------------------------------- Vorlagen (als Entwurf: nirgends live)
  if (opts.pageId === undefined) {
    const templates = db.prepare("SELECT id, name, elements FROM templates WHERE elements LIKE '%\"formular\"%'").all() as { id: number; name: string; elements: string }[];
    for (const tpl of templates) {
      const elements = parse<SnapshotElement[]>(tpl.elements, []);
      if (!Array.isArray(elements) || !elements.some((e) => e?.type === ELEMENT_TYPE && (isLegacy(e.data) || Object.values(e.translations ?? {}).some(isLegacy)))) continue;
      try {
        db.transaction(() => {
          for (const e of elements) {
            if (e?.type !== ELEMENT_TYPE) continue;
            const tr = e.translations ?? {};
            if (!isLegacy(e.data) && !Object.values(tr).some(isLegacy)) continue;
            const forms = assign(nameFor(str(e.data?.headline).trim() || `Formular – Vorlage „${tpl.name}“`, `Vorlage „${tpl.name}“`), false, { data: null, translations: {} }, { data: e.data, translations: tr });
            if (isLegacy(e.data)) e.data = withForm(e.data, forms.base);
            for (const [lang, t] of Object.entries(tr)) if (isLegacy(t)) tr[lang] = withForm(t, forms.langs.has(lang) ? forms.langs.get(lang)! : forms.base);
            result.converted++;
          }
          db.prepare('UPDATE templates SET elements = ? WHERE id = ?').run(JSON.stringify(elements), tpl.id);
        })();
      } catch (err) {
        result.failed++;
        ctx.log.warn({ err, template: tpl.id }, 'Formulare: Vorlage ließ sich nicht umstellen');
      }
    }
  }

  // ---------------------------------------------------------------- Einsendungen, deren Element schon umgestellt war
  // Ohne Formular (Element gelöscht, keins gewählt): `form_id = 0` – so wird nicht bei jedem Start erneut gesucht.
  // Kommt das Element zurück (Papierkorb), wird noch einmal nachgesehen.
  const open = db
    .prepare(
      `SELECT DISTINCT element_id FROM ext_forms_submissions
        WHERE form_name = '' AND (form_id IS NULL OR (form_id = 0 AND element_id IN (SELECT id FROM content_elements)))`,
    )
    .all() as { element_id: number }[];
  const assignSubmissions = db.prepare("UPDATE ext_forms_submissions SET form_id = ?, form_name = ? WHERE element_id = ? AND (form_id IS NULL OR form_id = 0) AND form_name = ''");
  for (const { element_id } of open) {
    const row = db.prepare('SELECT data FROM content_elements WHERE id = ?').get(element_id) as { data: string } | undefined;
    const data = parse<Data>(row?.data, {});
    // Altes Element, dessen Umstellung noch aussteht: später noch einmal
    if (row && isLegacy(data)) continue;
    const rec = typeof data.form === 'number' ? ctx.content.records.get(data.form) : null;
    if (rec && rec.type === FORM_TYPE) assignSubmissions.run(rec.id, str(rec.data.name), element_id);
    else db.prepare("UPDATE ext_forms_submissions SET form_id = 0 WHERE element_id = ? AND form_id IS NULL AND form_name = ''").run(element_id);
  }
  return result;
}
