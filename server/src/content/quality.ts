import type { AppContext } from '../core/context';
import type { PageRecord } from '../core/types';
import type { FieldDef } from './fields';

/**
 * Qualitätssicherung: geht alle Seiten durch und sammelt, was vor dem Veröffentlichen auffallen sollte
 * (fehlende Alt-Texte und SEO-Angaben, Links ins Leere, leere Pflichtfelder, vergessene Platzhalter, fehlende
 * Übersetzungen …). Geprüft wird der Arbeitsstand – das, was als Nächstes live gehen würde.
 */
export type FindingKind = 'link' | 'required' | 'placeholder' | 'alt' | 'seo' | 'empty' | 'translation' | 'stale' | 'external';
export interface Finding {
  kind: FindingKind;
  /** error = kaputt für Besucher, warn = sollte behoben werden, info = zur Kenntnis */
  severity: 'error' | 'warn' | 'info';
  pageId: number;
  elementId: number | null;
  /** Was genau, in einem Satz */
  message: string;
}
export const KINDS: { kind: FindingKind; label: string; severity: Finding['severity'] }[] = [
  { kind: 'link', label: 'Links ins Leere', severity: 'error' },
  { kind: 'external', label: 'Externe Links defekt', severity: 'error' },
  { kind: 'required', label: 'Pflichtfelder leer', severity: 'error' },
  { kind: 'placeholder', label: 'Platzhalter vergessen', severity: 'warn' },
  { kind: 'alt', label: 'Bilder ohne Alt-Text', severity: 'warn' },
  { kind: 'seo', label: 'SEO-Angaben fehlen', severity: 'warn' },
  { kind: 'empty', label: 'Seiten ohne Inhalt', severity: 'warn' },
  { kind: 'translation', label: 'Übersetzung fehlt', severity: 'info' },
  { kind: 'stale', label: 'Lange nicht veröffentlicht', severity: 'info' },
];
const PLACEHOLDER_TEXT = 'Hier steht dein Text. Klick hinein und schreib los.';
const STALE_DAYS = 14;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const blank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Text und Link-Adressen aus einem Rich-Text-Dokument */
function readDoc(node: unknown, out: { text: string; hrefs: string[] }) {
  if (!isObj(node)) return;
  if (typeof node.text === 'string') out.text += node.text;
  for (const mark of Array.isArray(node.marks) ? node.marks : []) {
    if (isObj(mark) && mark.type === 'link' && isObj(mark.attrs) && typeof mark.attrs.href === 'string') out.hrefs.push(mark.attrs.href);
  }
  for (const child of Array.isArray(node.content) ? node.content : []) readDoc(child, out);
}

export interface QualityReport {
  checkedAt: string;
  pages: { id: number; title: string; path: string; status: string }[];
  findings: Finding[];
  /** Adressen außerhalb der eigenen Website, die in Inhalten verlinkt sind (für die Prüfung auf Wunsch) */
  externalLinks: { url: string; pageId: number; elementId: number | null }[];
}

export function checkQuality(ctx: AppContext, mounts: number[] | null): QualityReport {
  const all = ctx.pages.all();
  const paths = ctx.pages.paths();
  const byId = new Map(all.map((p) => [p.id, p]));
  const known = new Set([...paths.values()].map((p) => p.replace(/(?<!\/)\/+$/, '') || '/'));
  const languages = ctx.settings.site().languages;
  const translations = languages.slice(1).map((l) => ({ ...l, pages: ctx.translations.pagesFor(l.code) }));
  const findings: Finding[] = [];
  const externalLinks: QualityReport['externalLinks'] = [];
  const visible = all.filter((p) => p.kind === 'page' && ctx.pages.isWithin(p.id, mounts));

  for (const page of visible) {
    const add = (kind: FindingKind, severity: Finding['severity'], message: string, elementId: number | null = null) => findings.push({ kind, severity, pageId: page.id, elementId, message });
    const live = page.status === 'published';
    const elements = ctx.elements.forPage(page.id);

    if (live && elements.filter((e) => !e.hidden).length === 0) add('empty', 'warn', 'Die Seite ist veröffentlicht, hat aber keine sichtbaren Inhalte.');
    if (!page.meta.noIndex) {
      const missing = [!page.meta.seoTitle?.trim() && 'SEO-Titel', !page.meta.seoDescription?.trim() && 'Beschreibung'].filter(Boolean);
      if (missing.length) add('seo', 'warn', `${missing.join(' und ')} ${missing.length > 1 ? 'fehlen' : 'fehlt'} – Suchmaschinen zeigen dann nur den Seitentitel.`);
    }
    if (page.contentChanged && live && Date.now() - Date.parse(page.updatedAt) > STALE_DAYS * 86_400_000) {
      add('stale', 'info', `Seit über ${STALE_DAYS} Tagen gibt es gespeicherte Änderungen, die nicht veröffentlicht sind.`);
    }
    if (live) {
      for (const lang of translations) {
        const t = lang.pages.get(page.id);
        if (!t) add('translation', 'info', `Noch nicht übersetzt: ${lang.name}.`);
        else if (t.status !== 'published') add('translation', 'info', `Die Übersetzung ${lang.name} ist angelegt, aber nicht veröffentlicht.`);
      }
    }

    for (const el of elements) {
      if (el.hidden) continue;
      const type = ctx.contentTypes.get(el.type);
      if (!type) continue;
      const here = (kind: FindingKind, severity: Finding['severity'], message: string) => add(kind, severity, `${type.name}: ${message}`, el.id);
      const checkHref = (href: string, where: string) => {
        if (/^https?:\/\//i.test(href)) externalLinks.push({ url: href, pageId: page.id, elementId: el.id });
        else if (href.startsWith('/') && !href.startsWith('/uploads/')) {
          const path = (href.split(/[?#]/)[0] ?? '').replace(/(?<!\/)\/+$/, '') || '/';
          const lang = languages.slice(1).find((l) => path === `/${l.code}` || path.startsWith(`/${l.code}/`));
          if (!known.has(path) && !lang) here('link', 'error', `Der Link „${href}“ ${where} führt zu keiner Seite.`);
        }
      };
      const walk = (fields: FieldDef[], data: Obj, depth: number) => {
        for (const f of fields) {
          const v = data[f.key];
          if (f.required && blank(v)) here('required', 'error', `Das Pflichtfeld „${f.label}“ ist leer.`);
          if (f.type === 'text' && typeof v === 'string' && v.trim() && v.trim() === f.label.trim()) here('placeholder', 'warn', `In „${f.label}“ steht noch der Platzhalter.`);
          if (f.type === 'textarea' && v === PLACEHOLDER_TEXT) here('placeholder', 'warn', `In „${f.label}“ steht noch der Platzhaltertext.`);
          if (f.type === 'richtext' && v) {
            const doc = { text: '', hrefs: [] as string[] };
            readDoc(v, doc);
            if (doc.text.trim() === PLACEHOLDER_TEXT) here('placeholder', 'warn', `In „${f.label}“ steht noch der Platzhaltertext.`);
            for (const href of doc.hrefs) checkHref(href, `im Text „${f.label}“`);
          }
          if (f.type === 'media' && typeof v === 'number') {
            const media = ctx.media.get(v);
            if (media && media.mime.startsWith('image/') && !media.alt.trim()) here('alt', 'warn', `Das Bild „${media.originalName}“ hat keinen Alt-Text.`);
          }
          if (f.type === 'link' && isObj(v)) {
            if (v.type === 'page') {
              const target = typeof v.pageId === 'number' ? byId.get(v.pageId) : undefined;
              if (!target) here('link', 'error', `„${f.label}“ zeigt auf eine Seite, die es nicht mehr gibt.`);
              else if (live && target.status !== 'published') {
                // Den Titel gibt es nur im eigenen Bereich – ein Link auf eine beliebige Nummer verriete sonst fremde Entwürfe
                if (ctx.pages.isWithin(target.id, mounts)) here('link', 'error', `„${f.label}“ zeigt auf „${target.title}“ – diese Seite ist nicht veröffentlicht.`);
                else here('link', 'error', `„${f.label}“ zeigt auf eine Seite, die nicht veröffentlicht ist.`);
              }
            } else if (typeof v.url === 'string') checkHref(v.url, `in „${f.label}“`);
          }
          if (depth < 4 && Array.isArray(v)) {
            for (const item of v) {
              if (!isObj(item)) continue;
              if (f.type === 'repeater') walk(f.fields ?? [], item, depth + 1);
              const nested = f.type === 'blocks' ? ctx.contentTypes.get(String(item.type)) : null;
              if (nested && isObj(item.data)) walk(nested.fields, item.data, depth + 1);
            }
          }
        }
      };
      walk(type.fields, el.data, 0);
    }
  }
  const order = new Map(KINDS.map((k, i) => [k.kind, i]));
  findings.sort((a, b) => order.get(a.kind)! - order.get(b.kind)! || a.pageId - b.pageId);
  return {
    checkedAt: new Date().toISOString(),
    pages: visible.map((p: PageRecord) => ({ id: p.id, title: p.title, path: paths.get(p.id) ?? '/', status: p.status })),
    findings,
    externalLinks,
  };
}
