import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import aiPages, { setModelRequestForTests } from '../../extensions/ai-pages/index';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { GenerateError, ask, chooseAccess, claudeCodeRequest, codexRequest, geminiRequest, listModels, openAiRequest, type ModelRequestInput, type Net } from '../../extensions/ai-pages/access';
import { guardedFetch } from '../src/lib/net';
import { describeElement, toElementData, usableTypes } from '../../extensions/ai-pages/fields';
import { MAX_TURNS, buildStepSchema } from '../../extensions/ai-pages/agent';
import { checkSvg, renderSvg } from '../../extensions/ai-pages/images';
import type { ContentTypeDef } from '../src/core/types';

/**
 * Extension „Seiten-Assistent“: Die Anfragen an die KI sind hier durch feste Antworten ersetzt – geprüft wird alles
 * drumherum (Antwortformat, Umrechnen in beide Richtungen, Ausführen der Aktionen, Rechte, Fehlerfälle).
 */
let t: TestApp;
/** Weg ins Netz wie im Betrieb (über die Sperren des Servers) – die Testserver laufen auf 127.0.0.1 */
const net: Net = { send: (url, init) => guardedFetch(init.method, url, { ...init, allowPrivate: true, maxBytes: 10 * 1024 * 1024 }) };
afterEach(async () => {
  setModelRequestForTests(null);
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });

interface Block {
  type: string;
  title?: string;
  text?: string;
  tone?: string;
  fields?: { key: string; type: string }[];
  rows?: Record<string, unknown>[];
  items?: { action: string; label: string }[];
  rowActions?: { action: string }[];
}
interface View {
  refresh?: number;
  blocks: Block[];
}
const MODULE = '/api/admin/modules/ai-pages/assistent';
const view = async (cookie = t.token) => ((await api('GET', MODULE, undefined, cookie)).json() as { view: View }).view;
const run = (prompt: string, cookie = t.token) => api('POST', `${MODULE}/actions/ausfuehren`, { values: { prompt } }, cookie);

/** `confirm`: Soll der Assistent vor dem Ausführen seinen Plan zeigen? (Für die meisten Tests aus – sie prüfen das Ausführen.) */
async function start(confirm = false) {
  t = await createTestApp({ demo: true, extensions: [aiPages] });
  expect((await api('POST', '/api/admin/extensions/ai-pages/enable')).statusCode).toBe(200);
  if (!confirm) expect((await api('PUT', '/api/admin/extensions/ai-pages/settings', { confirm: false })).statusCode).toBe(200);
}
const act = (name: string, row?: number, cookie = t.token) => api('POST', `${MODULE}/actions/${name}`, row === undefined ? {} : { row }, cookie);
/** Den Vorschlag bestätigen, der gerade zu sehen ist */
const confirm = async () => {
  const items = (await view()).blocks.find((b) => b.type === 'actions')?.items as { action: string; row?: string }[] | undefined;
  return api('POST', `${MODULE}/actions/bestaetigen`, { row: items?.find((i) => i.action === 'bestaetigen')?.row });
};

/** Wartet, bis der Lauf im Hintergrund fertig ist, und gibt die Ergebnis-Meldung zurück */
async function finished(cookie = t.token) {
  for (let i = 0; i < 500; i++) {
    const v = await view(cookie);
    if (!v.refresh) return v.blocks.find((b) => b.type === 'text')!;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Lauf wurde nicht fertig');
}

const EMPTY = { read: [], createImages: [], createTypes: [], createPages: [], updatePages: [], deletePages: [], done: true, summary: '' };
type StepInput = Partial<Record<keyof typeof EMPTY, unknown>> & { createRecords?: unknown };
/** Ersetzt die KI: beantwortet die Schritte der Reihe nach (der letzte gilt für alle weiteren); merkt sich die Anfragen */
function script(...steps: StepInput[]) {
  const calls: ModelRequestInput[] = [];
  setModelRequestForTests(async (input) => {
    calls.push(input);
    return { stopReason: 'end_turn', text: JSON.stringify({ ...EMPTY, ...steps[Math.min(calls.length, steps.length) - 1] }) };
  });
  return calls;
}

interface PageRow {
  id: number;
  title: string;
  path: string;
  status: string;
  contentChanged: boolean;
  meta: Record<string, unknown>;
}
const allPages = async () => (await api('GET', '/api/admin/pages')).json() as PageRow[];
const byPath = async (p: string) => (await allPages()).find((x) => x.path === p)!;
const elementsOf = async (id: number) => ((await api('GET', `/api/admin/pages/${id}`)).json() as { elements: { id: number; type: string; data: Record<string, unknown> }[] }).elements;
const types = async () => (await api('GET', '/api/admin/content-types')).json() as ContentTypeDef[];
const media = async () => ((await api('GET', '/api/admin/media')).json() as { items: { id: number; mime: string; alt: string; width: number; height: number; originalName: string }[] }).items;
const body = (text: string) => [{ kind: 'paragraph', text, items: [] }];
const page = (title: string, parent = '', elements: unknown[] = []) => ({ title, parent, seoTitle: '', seoDescription: '', elements });
const change = { title: '', seoTitle: '', seoDescription: '', rewrite: [], add: [], remove: [], order: [] };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><defs><linearGradient id="g"><stop offset="0" stop-color="#336699"/><stop offset="1" stop-color="#99ccff"/></linearGradient></defs><rect width="1600" height="900" fill="url(#g)"/><circle cx="800" cy="450" r="200" fill="#fff"/></svg>';

describe('Seiten-Assistent: Aktionen im Seiten-Editor', () => {
  interface Action {
    extension: string;
    key: string;
    target: string;
    label: string;
    purpose: string | null;
    input: { required: boolean; options: { value: string; label: string }[] | null } | null;
  }
  const actions = async (cookie = t.token) => (await api('GET', '/api/admin/editor-actions', undefined, cookie)).json() as Action[];
  const editor = (key: string, payload: object, cookie = t.token) => api('POST', `/api/admin/editor-actions/ai-pages/${key}`, payload, cookie);
  /** Ersetzt die KI durch eine feste Antwort und merkt sich die Anfragen */
  function reply(answer: (input: ModelRequestInput) => unknown) {
    const calls: ModelRequestInput[] = [];
    setModelRequestForTests(async (input) => {
      calls.push(input);
      return { stopReason: 'end_turn', text: JSON.stringify(answer(input)) };
    });
    return calls;
  }

  it('füllt ein leeres Element nach Beschreibung – mit gezeichnetem Bild – und lässt sich zurücknehmen', async () => {
    await start();
    const kontakt = await byPath('/kontakt');
    const el = (await api('POST', `/api/admin/pages/${kontakt.id}/elements`, { type: 'text-image' })).json() as { id: number };
    const calls = reply(() => ({
      images: [{ alt: 'Werkstatt mit Hebebühne', format: 'quer', svg: SVG }],
      element: { type: 'text-image', data: { headline: 'Unser Werkstatt-Service', body: body('Schnell, fair, mit Leihwagen.'), image: 'bild:1', imagePosition: 'right' } },
    }));

    const res = await editor('fuellen', { pageId: kontakt.id, elementId: el.id, input: 'Werkstatt-Service, dazu ein Bild' });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { message: string }).message).toContain('ein Bild gezeichnet');
    // Die Anfrage nennt den Auftrag und lässt Bilder zu; das Antwortformat ist auf diesen einen Typ festgelegt
    expect(calls[0]!.user).toContain('Werkstatt-Service, dazu ein Bild');
    expect(JSON.stringify(calls[0]!.schema)).toContain('"enum":["text-image"]');
    expect(Object.keys((calls[0]!.schema as { properties: object }).properties)).toEqual(['images', 'element']);

    const files = await media();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ mime: 'image/webp', alt: 'Werkstatt mit Hebebühne' });
    const filled = (await elementsOf(kontakt.id)).find((e) => e.id === el.id)!;
    expect(filled.data).toMatchObject({ headline: 'Unser Werkstatt-Service', image: files[0]!.id });

    // Steht im Verlauf und lässt sich dort zurücknehmen: Inhalt wieder leer, Bild wieder weg
    expect((await act('zuruecknehmen')).statusCode).toBe(200);
    expect((await elementsOf(kontakt.id)).find((e) => e.id === el.id)!.data.headline).toBeFalsy();
    expect(await media()).toHaveLength(0);
  });

  it('überarbeitet vorhandenen Inhalt und lässt bestehen, was die KI nicht ändert', async () => {
    await start();
    const produkte = await byPath('/produkte');
    const before = (await elementsOf(produkte.id))[0]!;
    reply(() => ({ element: { type: before.type, data: { ...Object.fromEntries(Object.keys(before.data).map((k) => [k, ''])), headline: 'Was wir bauen', body: body('Kurz und klar.') } } }));
    expect((await editor('fuellen', { pageId: produkte.id, elementId: before.id, input: '' })).statusCode).toBe(200);
    const after = (await elementsOf(produkte.id))[0]!;
    expect(after.data.headline).toBe('Was wir bauen');
    // Veröffentlichte Seite: nur der Arbeitsstand ändert sich
    expect((await byPath('/produkte')).contentChanged).toBe(true);
    // Ein Element einer anderen Seite lässt sich nicht unterschieben
    const ueber = await byPath('/ueber-uns');
    expect((await editor('fuellen', { pageId: ueber.id, elementId: before.id, input: 'x' })).statusCode).toBe(404);
  });

  it('ergänzt nur fehlende SEO-Angaben', async () => {
    await start();
    const kontakt = await byPath('/kontakt');
    await api('PATCH', `/api/admin/pages/${kontakt.id}`, { meta: { seoTitle: 'Schon da' } });
    const calls = reply(() => ({ seoTitle: 'Neuer Titel', seoDescription: 'So erreichst du uns: Telefon, E-Mail und Anfahrt auf einen Blick.' }));
    expect((await editor('seo', { pageId: kontakt.id })).statusCode).toBe(200);
    let meta = (await byPath('/kontakt')).meta;
    expect(meta).toMatchObject({ seoTitle: 'Schon da', seoDescription: 'So erreichst du uns: Telefon, E-Mail und Anfahrt auf einen Blick.' });
    // Beim zweiten Mal gibt es nichts mehr zu tun – ohne weitere Anfrage
    expect(((await editor('seo', { pageId: kontakt.id })).json() as { message: string }).message).toContain('schon gepflegt');
    expect(calls).toHaveLength(1);
    expect((await act('zuruecknehmen')).statusCode).toBe(200);
    meta = (await byPath('/kontakt')).meta;
    expect(meta.seoTitle).toBe('Schon da');
    expect(meta.seoDescription).toBeFalsy();
  });

  it('bietet Übersetzen nur mit zweiter Sprache an und speichert die Übersetzung als Entwurf', async () => {
    await start();
    expect((await actions()).map((a) => a.key)).toEqual(['fuellen', 'seo']);
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    expect((await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] })).statusCode).toBe(200);
    const offered = await actions();
    expect(offered.find((a) => a.key === 'uebersetzen')!.input).toMatchObject({ required: true, options: [{ value: 'en', label: 'English' }] });

    const produkte = await byPath('/produkte');
    const els = await elementsOf(produkte.id);
    reply(() => ({
      title: 'Products',
      seoTitle: '',
      seoDescription: '',
      elements: els.map((e) => ({ id: e.id, type: e.type, data: { ...Object.fromEntries(Object.keys(e.data).map((k) => [k, ''])), headline: 'Our products', body: body('An overview.') } })),
    }));
    expect((await editor('uebersetzen', { pageId: produkte.id, input: 'fr' })).statusCode).toBe(400);
    const res = await editor('uebersetzen', { pageId: produkte.id, input: 'en' });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { message: string }).message).toContain('Nach English übersetzt');
    const tr = (await api('GET', `/api/admin/pages/${produkte.id}/translations/en`)).json() as { translation: { title: string; status: string }; elements: Record<number, Record<string, unknown>> };
    expect(tr.translation).toMatchObject({ title: 'Products', status: 'draft' });
    expect(tr.elements[els[0]!.id]!.headline).toBe('Our products');
    // Das Original bleibt, wie es war
    expect((await elementsOf(produkte.id))[0]!.data.headline).toBe(els[0]!.data.headline);
  });

  it('übersetzt eine Seite in alle Sprachen und die ganze Website in einem Auftrag', async () => {
    await start();
    const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
    const languages = [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }, { code: 'fr', name: 'Français' }];
    expect((await api('PUT', '/api/admin/settings', { ...site, languages })).statusCode).toBe(200);
    // Am Zweck erkennt das Backend die Aktionen und bietet sie direkt in der Übersetzung an
    expect((await actions()).filter((a) => a.purpose === 'translate' && a.target === 'page').map((a) => a.key)).toEqual(['uebersetzen']);
    // Mit mehr als einer Fremdsprache steht „Alle Sprachen“ zur Wahl
    expect((await actions()).find((a) => a.key === 'uebersetzen')!.input).toMatchObject({ options: [{ value: '*', label: 'Alle Sprachen' }, { value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }] });
    const calls = reply((input) => ({ title: `T:${/"zielsprache": "([^"]+)"/.exec(JSON.stringify(input).replace(/\\"/g, '"'))?.[1] ?? '?'}`, slug: 'Get in Touch!', navTitle: 'Nav', seoTitle: '', seoDescription: '', elements: [] }));
    const tr = async (id: number, lang: string) => {
      const res = await api('GET', `/api/admin/pages/${id}/translations/${lang}`);
      return (res.json() as { translation: { title: string; slug: string; status: string; meta: { navTitle?: string } } | null }).translation;
    };

    const kontakt = await byPath('/kontakt');
    const one = await editor('uebersetzen', { pageId: kontakt.id, input: '*' });
    expect(one.statusCode).toBe(200);
    expect((one.json() as { message: string }).message).toContain('In 2 Sprachen übersetzt (English, Français)');
    expect(calls).toHaveLength(2);
    // Auch die Adresse wird übersetzt (sauber umgeschrieben); ein Navigationstitel nur, wenn die Seite einen hat
    expect((one.json() as { message: string }).message).not.toContain('undefined');
    expect(await tr(kontakt.id, 'en')).toMatchObject({ title: 'T:English (en)', slug: 'get-in-touch', status: 'draft' });
    expect((await tr(kontakt.id, 'en'))!.meta.navTitle).toBeUndefined();
    expect(await tr(kontakt.id, 'fr')).toMatchObject({ title: 'T:Français (fr)', slug: 'get-in-touch', status: 'draft' });

    // Ganze Website: nur was fehlt – „Kontakt“ ist schon übersetzt und kostet keine Anfrage mehr
    const form = (await view()).blocks.find((b) => b.type === 'form' && b.title === 'Website übersetzen');
    expect(form).toBeTruthy();
    const pages = ((await api('GET', '/api/admin/pages')).json() as { id: number; kind: string }[]).filter((p) => p.kind === 'page');
    expect((await api('POST', `${MODULE}/actions/uebersetzen`, { values: { lang: '*', scope: 'missing' } })).statusCode).toBe(200);
    const done = await finished();
    expect(done.text).toContain(`${(pages.length - 1) * 2} Übersetzungen gespeichert`);
    expect(calls).toHaveLength(2 + (pages.length - 1) * 2);
    for (const p of pages) for (const lang of ['en', 'fr']) expect((await tr(p.id, lang))?.status).toBe('draft');
    // Dieselbe Adresse gibt es je Ebene nur einmal: Wo sie schon vergeben ist, bleibt die bisherige – nichts scheitert
    const slugs = await Promise.all(pages.map(async (p) => (await tr(p.id, 'en'))!.slug));
    expect(slugs.filter((s) => s === 'get-in-touch').length).toBeGreaterThanOrEqual(1);
    expect(slugs.some((s) => s !== 'get-in-touch')).toBe(true);
    // Noch einmal: nichts mehr zu tun, keine Anfrage
    expect(((await api('POST', `${MODULE}/actions/uebersetzen`, { values: { lang: 'en', scope: 'missing' } })).json() as { message: string }).message).toContain('nichts zu übersetzen');
    expect(calls).toHaveLength(2 + (pages.length - 1) * 2);
    // „Alle neu“ für eine Sprache übersetzt jede Seite noch einmal
    expect((await api('POST', `${MODULE}/actions/uebersetzen`, { values: { lang: 'fr', scope: 'all' } })).statusCode).toBe(200);
    expect((await finished()).text).toContain(`${pages.length} Übersetzungen gespeichert`);
    // Ist eine Übersetzung online, ändert ein neuer Lauf ihre Adresse nicht mehr
    const en = (await tr(kontakt.id, 'en'))!;
    expect((await api('PUT', `/api/admin/pages/${kontakt.id}/translations/en`, { title: en.title, slug: 'contact-us', status: 'published', meta: {} })).statusCode).toBe(200);
    expect((await editor('uebersetzen', { pageId: kontakt.id, input: 'en' })).statusCode).toBe(200);
    expect(await tr(kontakt.id, 'en')).toMatchObject({ slug: 'contact-us', status: 'published' });
    // Ein einzelnes Element übersetzen: steht als eigene Aktion bereit und speichert nur dessen Übersetzung
    expect((await actions()).filter((a) => a.purpose === 'translate').map((a) => `${a.target}:${a.key}`).sort()).toEqual(['element:element-uebersetzen', 'page:uebersetzen']);
    const ueber = await byPath('/produkte');
    const el = (await elementsOf(ueber.id))[0]!;
    reply(() => ({ element: { type: el.type, data: { ...Object.fromEntries(Object.keys(el.data).map((k) => [k, ''])), headline: 'Our workshop', body: body('Fast and fair.') } } }));
    const single = await editor('element-uebersetzen', { pageId: ueber.id, elementId: el.id, input: 'en' });
    expect(single.statusCode).toBe(200);
    expect((single.json() as { message: string }).message).toContain('nach English übersetzt');
    const saved = ((await api('GET', `/api/admin/pages/${ueber.id}/translations/en`)).json() as { elements: Record<string, unknown> }).elements;
    expect(saved[el.id]).toMatchObject({ headline: 'Our workshop' });
    expect((await editor('element-uebersetzen', { pageId: ueber.id, elementId: el.id, input: 'xx' })).statusCode).toBe(400);

    // Eigenschaften fürs Formular: Die KI schlägt vor, gespeichert wird dabei nichts
    reply(() => ({ title: 'Contact', slug: 'Get in touch', navTitle: 'Contact us', seoTitle: 'SEO', seoDescription: 'Text' }));
    const before = await tr(kontakt.id, 'en');
    const proposal = await api('POST', '/api/ext/ai-pages/translate-properties', { pageId: kontakt.id, lang: 'en' });
    expect(proposal.statusCode).toBe(200);
    // Navigationstitel und SEO-Angaben nur, wenn die Seite selbst welche hat
    expect(proposal.json()).toMatchObject({ title: 'Contact', slug: 'Get in touch', navTitle: '' });
    expect(await tr(kontakt.id, 'en')).toEqual(before);
    expect((await api('POST', '/api/ext/ai-pages/translate-properties', { pageId: kontakt.id, lang: 'xx' })).statusCode).toBe(422);
  });

  it('beachtet Rechte und Seitenbereiche', async () => {
    await start();
    const KI = 'ext.ai-pages.generate';
    const produkte = await byPath('/produkte');
    const ueber = await byPath('/ueber-uns');
    const el = (await elementsOf(ueber.id))[0] ?? ((await api('POST', `/api/admin/pages/${ueber.id}/elements`, { type: 'text' })).json() as { id: number });
    const role = async (name: string, permissions: string[], pageMounts: number[] = []) =>
      ((await api('POST', '/api/admin/roles', { name, permissions, pageMounts })).json() as { id: number }).id;
    const login = async (email: string, roleId: number) => {
      expect((await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds: [roleId] })).statusCode).toBe(200);
      return t.login(email, 'auch-geheim-456');
    };
    const calls = reply(() => ({ element: { type: 'text', data: {} } }));

    // Ohne das Recht der Extension gibt es die Aktionen nicht
    const plain = await login('ohne@example.com', await role('Ohne KI', ['pages.view', 'pages.edit']));
    expect(await actions(plain)).toEqual([]);
    expect((await editor('fuellen', { pageId: ueber.id, elementId: el.id, input: 'x' }, plain)).statusCode).toBe(403);
    // Mit Seitenbereich: nur dort
    const mounted = await login('bereich@example.com', await role('KI im Bereich', ['pages.view', 'pages.edit', KI], [produkte.id]));
    expect((await actions(mounted)).map((a) => a.key)).toContain('fuellen');
    expect((await editor('fuellen', { pageId: ueber.id, elementId: el.id, input: 'x' }, mounted)).statusCode).toBe(403);
    expect(calls).toHaveLength(0);
  });
});

describe('Seiten-Assistent: Antwortformat, Umrechnung und Bilder', () => {
  it('baut ein Antwortformat, das die KI-Schnittstellen annehmen', async () => {
    await start();
    const all = await types();
    const usable = usableTypes(all).map((x) => x.key);
    expect(usable).toEqual(expect.arrayContaining(['hero', 'text', 'text-image', 'faq', 'cta', 'gallery']));
    expect(usable).not.toContain('columns'); // nur verschachtelte Elemente

    // Structured Outputs: jedes Objekt geschlossen und alle Eigenschaften Pflicht; keine Längen- oder Zahlengrenzen
    const schema = buildStepSchema({ elementTypes: usableTypes(all), recordTypes: [] });
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      const o = node as Record<string, unknown>;
      if (o.type === 'object') {
        expect(o.additionalProperties).toBe(false);
        expect([...(o.required as string[])].sort()).toEqual(Object.keys(o.properties as object).sort());
      }
      for (const banned of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'pattern', '$ref']) expect(o).not.toHaveProperty(banned);
      Object.values(o).forEach(walk);
    };
    walk(schema);
    expect(Object.keys(schema.properties as object)).toEqual(['read', 'createImages', 'createTypes', 'createPages', 'updatePages', 'deletePages', 'done', 'summary']);
    // Datensätze nur, wenn es Sammlungen gibt; ganz ohne Elementtypen bleibt das Format trotzdem gültig
    const record = { key: 'news', name: 'News', description: '', icon: '', group: '', kind: 'record', source: 'user', readOnly: false, fields: [{ key: 'title', label: 'Titel', type: 'text' }] } as ContentTypeDef;
    const withRecords = buildStepSchema({ elementTypes: [], recordTypes: [record] });
    expect(Object.keys(withRecords.properties as object)).toContain('createRecords');
    walk(withRecords);
  });

  it('rechnet neue Inhalte in gültige Feldwerte um – mit Verweisen auf Seiten und Bilder', async () => {
    await start();
    const byKey = new Map((await types()).map((x) => [x.key, x]));
    const fill = { newPageIds: [11, undefined, 13], pageExists: (id: number) => [5, 11, 13].includes(id), newImageIds: [70, undefined], imageExists: (id: number) => [7, 70].includes(id) };

    const hero = toElementData(byKey.get('hero')!, { headline: `  Zeile eins\nZeile zwei ${'x'.repeat(200)}`, subline: 'Sub', image: 'bild:1', ctaLabel: 'Mehr', ctaLink: 'neu:3' }, fill);
    expect(String(hero.headline)).toHaveLength(120); // gekürzt auf die Grenze des Feldes, einzeilig
    expect(String(hero.headline)).not.toContain('\n');
    expect(hero.ctaLink).toEqual({ type: 'page', pageId: 13, newTab: false });
    expect(hero.image).toBe(70);

    const image = (v: unknown) => toElementData(byKey.get('hero')!, { headline: 'H', subline: '', image: v, ctaLabel: '', ctaLink: '' }, fill).image;
    expect(image('medien:7')).toBe(7);
    for (const none of ['', 'bild:2', 'medien:999', 'https://example.com/x.png', 42]) expect(image(none)).toBeNull();

    const link = (v: unknown) => toElementData(byKey.get('cta')!, { title: 'T', text: '', buttonLabel: '', link: v, tone: 'neon' }, fill);
    expect(link('seite:5').link).toEqual({ type: 'page', pageId: 5, newTab: false });
    expect(link('https://example.com/a').link).toEqual({ type: 'url', url: 'https://example.com/a', newTab: false });
    for (const none of ['', 'neu:2', 'seite:999', 'javascript:alert(1)']) expect(link(none).link).toBeNull();
    expect(link('').tone ?? null).toBeNull(); // unbekannte Auswahl wird nicht übernommen

    const text = toElementData(byKey.get('text')!, { headline: 'H', body: [{ kind: 'heading', text: 'Titel', items: [] }, { kind: 'paragraph', text: 'Absatz', items: [] }, { kind: 'list', text: '', items: ['a', ' ', 'b'] }] }, fill);
    expect(text.body).toEqual({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Titel' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Absatz' }] },
        { type: 'bulletList', content: ['a', 'b'].map((x) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: x }] }] })) },
      ],
    });
  });

  it('zeigt der KI vorhandene Elemente in derselben Form – und behält beim Überarbeiten, was sie nicht ändert', async () => {
    await start();
    const usable = new Map(usableTypes(await types()).map((x) => [x.key, x]));
    const fill = { newPageIds: [], pageExists: (id: number) => id === 5, newImageIds: [99], imageExists: (id: number) => [42, 99].includes(id) };

    const hero = { id: 1, type: 'hero', data: { headline: 'Alt', subline: 'S', image: 42, ctaLabel: 'Los', ctaLink: { type: 'page', pageId: 5, newTab: true } } };
    const seen = describeElement(hero, usable) as { data: Record<string, unknown> };
    expect(seen).toMatchObject({ id: 1, type: 'hero', data: { headline: 'Alt', image: 'medien:42', ctaLink: 'seite:5' } });

    // Die KI ändert nur die Überschrift – Bild und Link bleiben; ein neues Bild ersetzt das alte
    // Ausrichtung sieht die KI nicht: Sie bleibt, solange der Aufbau gleich ist
    const p = (text: string, attrs?: object) => ({ type: 'paragraph', ...(attrs ? { attrs } : {}), content: [{ type: 'text', text }] });
    const h = (text: string, attrs: object) => ({ type: 'heading', attrs, content: [{ type: 'text', text }] });
    const old = { headline: '', body: { type: 'doc', content: [h('Titel', { level: 2, textAlign: 'center' }), { type: 'paragraph' }, p('Eins'), p('Zwei', { textAlign: 'end' })] } };
    const say = (...kinds: string[]) => ({ headline: '', body: kinds.map((kind, i) => ({ kind, text: `T${i}`, items: [] })) });
    expect(toElementData(usable.get('text')!, say('heading', 'paragraph', 'paragraph'), fill, old).body).toEqual({ type: 'doc', content: [h('T0', { level: 2, textAlign: 'center' }), p('T1'), p('T2', { textAlign: 'end' })] });
    expect(toElementData(usable.get('text')!, say('heading', 'paragraph'), fill, old).body).toEqual({ type: 'doc', content: [h('T0', { level: 2 }), p('T1')] });
    expect(toElementData(usable.get('hero')!, { ...seen.data, headline: 'Neu' }, fill, hero.data)).toMatchObject({ headline: 'Neu', image: 42, ctaLink: { type: 'page', pageId: 5 } });
    expect(toElementData(usable.get('hero')!, { ...seen.data, image: 'bild:1' }, fill, hero.data).image).toBe(99);
    // Ein Verweis ins Leere verliert das vorhandene Bild nicht
    expect(toElementData(usable.get('hero')!, { ...seen.data, image: 'medien:12345' }, fill, hero.data).image).toBe(42);

    // Richtext kommt als einfache Blöcke an
    const text = { id: 3, type: 'text', data: { headline: 'H', body: { type: 'doc', content: [{ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Über' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'fett', marks: [{ type: 'bold' }] }, { type: 'text', text: ' und normal' }] }, { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Punkt' }] }] }] }] } } };
    expect((describeElement(text, usable) as { data: { body: unknown } }).data.body).toEqual([
      { kind: 'heading', text: 'Über', items: [] },
      { kind: 'paragraph', text: 'fett und normal', items: [] },
      { kind: 'list', text: '', items: ['Punkt'] },
    ]);

    // Was die KI nicht schreiben kann, sieht sie nur als „bleibt oder wird entfernt“
    expect(describeElement({ id: 4, type: 'columns', data: { left: [] } }, usable)).toEqual({ id: 4, type: 'columns', hinweis: expect.stringContaining('nicht änderbar') });
  });

  it('nimmt nur harmlose Zeichnungen an und macht daraus eine gewöhnliche Bilddatei', async () => {
    expect(checkSvg(SVG)).toBeNull();
    expect(checkSvg(`<?xml version="1.0"?>\n<svg viewBox="0 0 10 10"><use href="#a"/><path id="a" d="M0 0h5v5z"/></svg>`)).toBeNull();
    for (const bad of [
      'Hier ist dein Bild: <svg></svg>',
      '<svg><script>alert(1)</script></svg>',
      '<svg><image href="data:image/png;base64,AAAA"/></svg>',
      '<svg><use href="https://example.com/x.svg#a"/></svg>',
      '<svg><rect fill="url(https://example.com/x)"/></svg>',
      '<svg><style>@import url(x.css);</style></svg>',
      '<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>',
      '<svg><foreignObject><div/></foreignObject></svg>',
      `<svg>${'<rect/>'.repeat(30_000)}</svg>`,
      '<svg><rect/>',
    ]) expect(checkSvg(bad), bad.slice(0, 50)).toBeTruthy();

    const meta = await sharp(await renderSvg(SVG, 'hoch')).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 900, height: 1200 });
  });
});

describe('Seiten-Assistent: Auftrag ausführen', () => {
  it('hat nur ein Eingabefeld', async () => {
    await start();
    script({});
    expect((await view()).blocks.find((b) => b.type === 'form')!.fields).toMatchObject([{ key: 'prompt', type: 'textarea' }]);
  });

  it('liest erst, legt dann Seiten mit Bildern an und überarbeitet vorhandene – alles nur im Arbeitsstand', async () => {
    await start();
    const produkte = await byPath('/produkte');
    const about = await byPath('/ueber-uns');
    const [intro] = await elementsOf(produkte.id);
    const [faq] = await elementsOf(about.id);
    expect(intro).toMatchObject({ type: 'text', data: { headline: 'Unsere Produkte' } });

    const calls = script(
      { read: [produkte.id, about.id, 99999], done: false },
      {
        summary: 'Zwei neue Seiten mit Bild angelegt und die Produktübersicht überarbeitet.',
        createImages: [
          { alt: 'Werkstatt mit Hobelbank', format: 'quer', svg: SVG },
          { alt: 'Böse', format: 'quer', svg: '<svg><script>alert(1)</script></svg>' },
        ],
        createPages: [
          page('Referenzen', `seite:${produkte.id}`, [
            { type: 'hero', data: { headline: 'Das haben wir gebaut', subline: '', image: 'bild:1', ctaLabel: 'Details', ctaLink: 'neu:2' } },
            { type: 'text-image', data: { headline: 'Mit Bild', body: body('Text.'), image: 'bild:1', imagePosition: 'left' } },
            { type: 'text-image', data: { headline: 'Ohne Pflichtbild', body: body('Text.'), image: 'bild:2', imagePosition: 'left' } },
            { type: 'gibt-es-nicht', data: {} },
          ]),
          page('Projekt Eins', 'neu:1', [{ type: 'text', data: { headline: 'Projekt Eins', body: body('Ein Beispielprojekt.') } }]),
        ],
        updatePages: [
          {
            ...change,
            pageId: produkte.id,
            title: 'Sortiment',
            rewrite: [{ id: intro!.id, type: 'text', data: { headline: 'Alles im Überblick', body: body('Neu geschrieben.') } }],
            add: [
              { after: intro!.id, type: 'cta', data: { title: 'Erster Zusatz', text: '', buttonLabel: 'Hin', link: 'neu:1', tone: 'brand' } },
              { after: intro!.id, type: 'cta', data: { title: 'Zweiter Zusatz', text: '', buttonLabel: '', link: '', tone: 'light' } },
              { after: 0, type: 'text', data: { headline: 'Ganz oben', body: body('Vorweg.') } },
            ],
            remove: [faq!.id], // gehört zu einer anderen Seite → wird nicht angefasst
          },
          { ...change, pageId: about.id, remove: [faq!.id] },
        ],
      },
      { summary: 'Fertig – das zweite Bild und ein Element ließen sich nicht anlegen.' },
    );

    expect((await run('Bau Referenzen mit Bildern auf und überarbeite die Produkte')).statusCode).toBe(200);
    const done = await finished();
    expect(done.tone, done.text).toBe('success');
    expect(done.text).toContain('Fertig – das zweite Bild');
    expect(done.text).toContain('Neu als Entwurf: /produkte/referenzen, /produkte/referenzen/projekt-eins.');
    expect(done.text).toContain('/produkte (1 Element geändert, 3 neu)');
    expect(done.text).toContain('/ueber-uns (1 gelöscht)');
    expect(done.text).toContain('1 Bild in der Medienverwaltung angelegt.');
    expect(done.text).toContain('erst mit „Veröffentlichen“ live');
    expect(done.text).toContain('Titel und SEO-Angaben von „Produkte“ bleiben unverändert');

    // Schritt 1: nur der Seitenbaum. Schritt 2: die gewählten Inhalte. Schritt 3: Protokoll mit den Fehlern zum Nachbessern
    expect(calls).toHaveLength(3);
    expect(calls[0]!.user).toContain('Bau Referenzen mit Bildern auf');
    expect(calls[0]!.user).toContain(`${produkte.id}  /produkte  „Produkte“  (veröffentlicht)`);
    expect(calls[0]!.user).not.toContain('Unsere Produkte');
    expect(calls[1]!.user).toContain('"headline": "Unsere Produkte"');
    expect(calls[1]!.user).toContain(`"id": ${intro!.id}`);
    expect(calls[1]!.user).not.toContain('Schön, dass du da bist'); // Startseite war nicht gewählt
    expect(calls[1]!.user).toContain(`Schritt 1: gelesen: seite:${produkte.id}, seite:${about.id}`);
    expect(calls[1]!.system).toContain('- faq:');
    const log = calls[2]!.user;
    expect(log).toContain('Bild 2 nicht angelegt: Das SVG enthält nicht erlaubte Bestandteile');
    expect(log).toContain('Element 3 (text-image) ausgelassen: image: Pflichtfeld');
    expect(log).toContain('Typ „gibt-es-nicht“ gibt es nicht');
    expect(log).toContain(`Element ${faq!.id} gehört nicht zu dieser Seite`);
    expect(log).toContain('Titel/SEO nicht geändert – die Seite ist veröffentlicht');
    expect(log).toContain('Alles im Überblick'); // der aktuelle Stand der gelesenen Seite

    // Das Bild liegt als gewöhnliche Datei in der Medienverwaltung und steckt in den Elementen
    const [image] = await media();
    expect(image).toMatchObject({ mime: 'image/webp', alt: 'Werkstatt mit Hobelbank', width: 1600, height: 900, originalName: 'werkstatt-mit-hobelbank.webp' });
    expect(await media()).toHaveLength(1);
    const referenzen = await byPath('/produkte/referenzen');
    const projekt = await byPath('/produkte/referenzen/projekt-eins');
    expect(referenzen.status).toBe('draft');
    expect((await elementsOf(referenzen.id)).map((e) => [e.type, e.data.image, e.data.ctaLink ?? null])).toEqual([
      ['hero', image!.id, { type: 'page', pageId: projekt.id, newTab: false }],
      ['text-image', image!.id, null],
    ]);
    expect((await t.req({ method: 'GET', url: '/page/produkte/referenzen' })).statusCode).toBe(404);

    // Überarbeitete Seite: Reihenfolge stimmt, Titel bleibt (veröffentlicht), als „geändert“ markiert
    const after = await elementsOf(produkte.id);
    expect(after.map((e) => e.data.headline ?? e.data.title)).toEqual(['Ganz oben', 'Alles im Überblick', 'Erster Zusatz', 'Zweiter Zusatz']);
    expect(after[1]!.id).toBe(intro!.id);
    expect(after[2]!.data.link).toEqual({ type: 'page', pageId: referenzen.id, newTab: false });
    expect(await byPath('/produkte')).toMatchObject({ title: 'Produkte', status: 'published', contentChanged: true });

    // Live sehen Besucher weiter den alten Stand – der neue erst in der Vorschau; „Verwerfen“ stellt ihn wieder her
    const headlines = async (preview: boolean) =>
      ((await t.req({ method: 'GET', url: `/page/produkte${preview ? '?preview=1' : ''}`, cookie: preview ? t.token : undefined })).json() as { page: { elements: { data: { headline: string } }[] } }).page.elements.map((e) => e.data.headline);
    expect(await headlines(false)).toEqual(['Unsere Produkte']);
    expect((await headlines(true))[1]).toBe('Alles im Überblick');
    expect((await api('POST', `/api/admin/pages/${produkte.id}/discard`, {})).statusCode).toBe(200);
    expect((await elementsOf(produkte.id)).map((e) => e.data.headline)).toEqual(['Unsere Produkte']);
  });

  it('legt neue Elementtypen an und benutzt sie im nächsten Schritt', async () => {
    await start();
    const calls = script(
      {
        done: false,
        createTypes: [
          {
            key: 'team-karte',
            name: 'Team-Karte',
            description: 'Stellt eine Person vor.',
            fields: [
              { key: 'name', label: 'Name', type: 'text', required: true, options: [], fields: [] },
              { key: 'rolle', label: 'Rolle', type: 'select', required: false, options: ['Leitung', 'Werkstatt'], fields: [] },
              { key: 'foto', label: 'Foto', type: 'media', required: false, options: [], fields: [] },
              { key: 'staerken', label: 'Stärken', type: 'list', required: false, options: [], fields: [{ key: 'text', label: 'Text', type: 'text', required: true, options: [] }] },
            ],
          },
          { key: 'Ungültiger Schlüssel!', name: 'Kaputt', description: '', fields: [] },
        ],
      },
      { createPages: [page('Team', '', [{ type: 'team-karte', data: { name: 'Ada', rolle: 'Leitung', foto: '', staerken: [{ text: 'Geduld' }] } }])], summary: 'Typ angelegt und benutzt.' },
    );
    await run('Leg einen Elementtyp für Team-Karten an und eine Team-Seite');
    const done = await finished();
    expect(done.tone, done.text).toBe('success');
    expect(done.text).toContain('Neue Elementtypen: Team-Karte.');
    expect(done.text).toContain('Neu als Entwurf: /team.');

    expect(JSON.stringify(calls[0]!.schema)).not.toContain('"enum":["team-karte"]');
    expect(JSON.stringify(calls[1]!.schema)).toContain('"enum":["team-karte"]'); // ab dem nächsten Schritt im Antwortformat
    expect(calls[1]!.system).toContain('- team-karte: Team-Karte – Stellt eine Person vor.');
    expect(calls[1]!.user).toContain('Elementtyp „team-karte“ angelegt');
    expect(calls[1]!.user).toContain('Elementtyp „Ungültiger Schlüssel!“ nicht angelegt');

    const type = (await types()).find((x) => x.key === 'team-karte')!;
    expect(type).toMatchObject({ name: 'Team-Karte', kind: 'element', source: 'user', readOnly: false });
    expect(type.fields.map((f) => [f.key, f.type])).toEqual([['name', 'text'], ['rolle', 'select'], ['foto', 'media'], ['staerken', 'repeater']]);
    const [card] = await elementsOf((await byPath('/team')).id);
    expect(card).toMatchObject({ type: 'team-karte', data: { name: 'Ada', rolle: 'Leitung', foto: null, staerken: [{ text: 'Geduld' }] } });
  });

  it('sortiert Elemente um und ändert Titel und SEO-Angaben bei Entwürfen', async () => {
    await start();
    const home = await byPath('/');
    const [hero, text] = await elementsOf(home.id);
    const kontakt = await byPath('/kontakt');
    expect(kontakt.status).toBe('draft');
    script({
      updatePages: [
        { ...change, pageId: home.id, order: [text!.id, hero!.id] },
        { ...change, pageId: kontakt.id, title: 'Kontakt & Anfahrt', seoDescription: 'So erreichen Sie uns.' },
      ],
    });
    await run('Text nach oben, besserer Titel für Kontakt');
    const done = await finished();
    expect(done.text).toContain('/ (umsortiert)');
    expect(done.text).toContain('/kontakt (Titel/SEO)');
    expect((await elementsOf(home.id)).map((e) => e.id)).toEqual([text!.id, hero!.id]);
    expect(await byPath('/kontakt')).toMatchObject({ title: 'Kontakt & Anfahrt', meta: { seoDescription: 'So erreichen Sie uns.' } });
  });

  it('löscht unveröffentlichte Seiten samt Unterseiten – veröffentlichte und die Startseite bleiben', async () => {
    await start();
    const kontakt = await byPath('/kontakt');
    const sub = (await api('POST', '/api/admin/pages', { title: 'Anfahrt', parentId: kontakt.id })).json() as { id: number };
    const produkte = await byPath('/produkte');
    const home = await byPath('/');
    const before = (await allPages()).length;

    const calls = script({ deletePages: [kontakt.id, produkte.id, home.id, 99999] }, {});
    await run('Räum auf');
    const done = await finished();
    expect(done.text).toContain('Gelöscht: „Kontakt“ (mit 1 Unterseite).');
    expect((await allPages()).length).toBe(before - 2);
    expect((await allPages()).some((p) => [kontakt.id, sub.id].includes(p.id))).toBe(false);
    expect(calls[1]!.user).toContain(`Seite ${produkte.id} nicht gelöscht: sie oder eine Unterseite ist veröffentlicht`);
    expect(calls[1]!.user).toContain(`Seite ${home.id} nicht gelöscht: die Startseite bleibt`);
    expect((await t.req({ method: 'GET', url: '/page/produkte' })).statusCode).toBe(200);
  });

  it('legt Datensätze in vorhandenen Sammlungen an', async () => {
    await start();
    expect((await api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'title', label: 'Titel', type: 'text', required: true }, { key: 'teaser', label: 'Teaser', type: 'textarea' }] })).statusCode).toBe(200);
    const calls = script({ createRecords: [{ type: 'news', data: { title: 'Neue Werkstatt', teaser: 'Wir sind umgezogen.' } }, { type: 'news', data: { title: '', teaser: '' } }] }, {});
    await run('Zwei News');
    expect((await finished()).text).toContain('1 Datensatz als Entwurf angelegt.');
    expect(calls[0]!.system).toContain('- news: News');
    const records = (await api('GET', '/api/admin/records?type=news')).json() as { title: string; status: string }[];
    expect(records).toMatchObject([{ title: 'Neue Werkstatt', status: 'draft' }]);
    expect(calls[1]!.user).toContain('Datensatz 2 (news) nicht angelegt: title: Pflichtfeld');
  });

  it('weicht aus, wenn es den Pfad schon gibt (Unterseiten der Startseite teilen ihn mit der obersten Ebene)', async () => {
    await start();
    script({ createPages: [page('Kontakt'), page('Kontakt')] });
    await run('Zwei Kontaktseiten');
    const done = await finished();
    expect(done.tone, done.text).toBe('success');
    expect(done.text).toContain('/kontakt-2, /kontakt-3');
  });

  it('sagt es, wenn nichts zu tun war, und meldet Ablehnung und Fehler verständlich', async () => {
    await start();
    const before = JSON.stringify(await allPages());

    script({ summary: 'Veröffentlichen kann ich nicht.' });
    await run('Stell alles live');
    expect(await finished()).toMatchObject({ tone: 'info', text: expect.stringContaining('Veröffentlichen kann ich nicht.') });

    setModelRequestForTests(async () => ({ stopReason: 'refusal', text: '' }));
    await run('x');
    expect(await finished()).toMatchObject({ tone: 'warning', text: expect.stringContaining('abgelehnt') });

    setModelRequestForTests(async () => ({ stopReason: 'max_tokens', text: '{"summary":"Halb' }));
    await run('x');
    expect((await finished()).text).toContain('zu lang');

    setModelRequestForTests(async () => {
      throw new Error('boom mit internem Detail');
    });
    await run('x');
    const failed = (await finished()).text!;
    expect(failed).toContain('Unerwarteter Fehler');
    expect(failed).toContain('Es wurde nichts geändert.');
    expect(failed).not.toContain('boom');
    expect(JSON.stringify(await allPages())).toBe(before);

    // Bricht es mittendrin ab, steht in der Meldung, was bis dahin schon ausgeführt wurde
    let n = 0;
    setModelRequestForTests(async () => {
      if (n++) throw new GenerateError('Claude Code hat nicht rechtzeitig geantwortet.');
      return { stopReason: 'end_turn', text: JSON.stringify({ ...EMPTY, done: false, createPages: [page('Halb fertig')] }) };
    });
    await run('x');
    const partial = await finished();
    expect(partial.tone).toBe('warning');
    expect(partial.text).toContain('nicht rechtzeitig geantwortet. Bis dahin ausgeführt: Neu als Entwurf: /halb-fertig.');
  });

  it('hört nach der Höchstzahl an Schritten auf und dreht sich nicht im Kreis', async () => {
    await start();
    let n = 0;
    const calls = script({ done: false });
    setModelRequestForTests(async (input) => {
      calls.push(input);
      return { stopReason: 'end_turn', text: JSON.stringify({ ...EMPTY, done: false, createPages: [page(`Seite ${++n}`)] }) };
    });
    await run('Immer weiter');
    const done = await finished();
    expect(calls).toHaveLength(MAX_TURNS);
    expect(done.text).toContain('Höchstzahl an Schritten');
    expect(calls[MAX_TURNS - 1]!.user).toContain(`Dies ist Schritt ${MAX_TURNS} von höchstens ${MAX_TURNS}.`);

    // Weder gelesen noch gehandelt und nicht fertig → sofort Schluss
    const idle = script({ done: false });
    await run('Nichts');
    await finished();
    expect(idle).toHaveLength(1);
  });

  it('lässt nur einen Auftrag gleichzeitig zu und zeigt währenddessen kein Formular', async () => {
    await start();
    let release!: () => void;
    setModelRequestForTests(() => new Promise((resolve) => (release = () => resolve({ stopReason: 'end_turn', text: JSON.stringify({ ...EMPTY, summary: 'Fertig.' }) }))));

    expect((await run('x')).statusCode).toBe(200);
    const running = await view();
    expect(running.refresh).toBe(3);
    expect(running.blocks.some((b) => b.type === 'form')).toBe(false);
    expect((await run('y')).statusCode).toBeGreaterThanOrEqual(400);
    release();
    expect((await finished()).text).toContain('Fertig.');
  });

  it('zeigt erst, was geplant ist, und führt nur nach Bestätigung aus', async () => {
    await start(true);
    const produkte = await byPath('/produkte');
    const [intro] = await elementsOf(produkte.id);
    const before = (await allPages()).length;
    const plan = {
      createPages: [page('Referenzen', `seite:${produkte.id}`, [{ type: 'text', data: { headline: 'H', body: body('T') } }])],
      updatePages: [{ ...change, pageId: produkte.id, rewrite: [{ id: intro!.id, type: 'text', data: { headline: 'Neu', body: body('Neu.') } }] }],
      summary: 'Erledigt.',
    };
    script(plan);

    // Verwerfen: nichts passiert
    expect((await run('Bau Referenzen auf')).json()).toMatchObject({ message: expect.stringContaining('was geplant ist') });
    const proposal = await finished();
    expect(proposal.text).toContain('schlägt die KI Folgendes vor');
    const waiting = await view();
    expect(waiting.blocks.find((b) => b.title === 'Geplant')!.rows!.map((r) => r.step)).toEqual([
      'Seite „Referenzen“ unter /produkte anlegen – Text',
      'Seite /produkte „Produkte“: 1 Element umschreiben',
    ]);
    expect(waiting.blocks.find((b) => b.type === 'actions')!.items!.map((i) => i.action)).toEqual(['bestaetigen', 'verwerfen']);
    expect(waiting.blocks.some((b) => b.type === 'form')).toBe(false);
    expect((await allPages()).length).toBe(before);
    expect((await run('Zweiter Auftrag')).statusCode).toBeGreaterThanOrEqual(400); // erst abschließen
    expect((await act('verwerfen')).statusCode).toBe(200);
    expect((await finished()).text).toContain('Verworfen – es wurde nichts geändert.');
    expect((await allPages()).length).toBe(before);
    expect((await elementsOf(produkte.id))[0]!.data.headline).toBe('Unsere Produkte');

    // Bestätigen: jetzt wird ausgeführt
    await run('Bau Referenzen auf');
    await finished();
    expect((await confirm()).statusCode).toBe(200);
    const done = await finished();
    expect(done.tone, done.text).toBe('success');
    expect(done.text).toContain('Neu als Entwurf: /produkte/referenzen.');
    expect((await elementsOf(produkte.id))[0]!.data.headline).toBe('Neu');
    expect((await act('bestaetigen')).statusCode).toBeGreaterThanOrEqual(400); // nichts mehr offen
  });

  it('führt den Verlauf und nimmt einen Auftrag vollständig zurück', async () => {
    await start();
    const produkte = await byPath('/produkte');
    const about = await byPath('/ueber-uns');
    const kontakt = await byPath('/kontakt');
    const home = await byPath('/');
    const [intro] = await elementsOf(produkte.id);
    const [faq] = await elementsOf(about.id);
    const [hero, text] = await elementsOf(home.id);
    await api('PATCH', `/api/admin/elements/${faq!.id}`, { settings: { anchor: 'fragen' } });
    // Inhaltlicher Stand (ohne Zeitstempel): Seitenbaum, Elemente samt Einstellungen und Reihenfolge, Medien, Typen
    const elements = async (id: number) =>
      ((await api('GET', `/api/admin/pages/${id}`)).json() as { elements: Record<string, unknown>[] }).elements.map((e) => ({ id: e.id, type: e.type, data: e.data, hidden: e.hidden, settings: e.settings }));
    const snapshot = async () =>
      JSON.stringify({
        pages: ((await allPages()) as unknown as Record<string, unknown>[]).map((p) => ({ id: p.id, parentId: p.parentId, sorting: p.sorting, title: p.title, slug: p.slug, status: p.status, meta: p.meta })),
        produkte: await elements(produkte.id),
        about: await elements(about.id),
        home: await elements(home.id),
        media: (await media()).map((m) => m.id),
        types: (await types()).map((x) => x.key),
      });
    const before = await snapshot();
    const kontaktBefore = await byPath('/kontakt');

    script(
      { done: false, createImages: [{ alt: 'Bild', format: 'quer', svg: SVG }], createTypes: [{ key: 'karte', name: 'Karte', description: '', fields: [{ key: 'titel', label: 'Titel', type: 'text', required: true, options: [], fields: [] }] }] },
      {
        summary: 'Alles umgebaut.',
        createPages: [page('Neu', '', [{ type: 'karte', data: { titel: 'Eins' } }])],
        updatePages: [
          { ...change, pageId: produkte.id, rewrite: [{ id: intro!.id, type: 'text', data: { headline: 'Anders', body: body('Anders.') } }], add: [{ after: -1, type: 'cta', data: { title: 'Zusatz', text: '', buttonLabel: '', link: '', tone: 'brand' } }] },
          { ...change, pageId: about.id, remove: [faq!.id] },
          { ...change, pageId: home.id, order: [text!.id, hero!.id] },
          { ...change, pageId: kontakt.id, title: 'Kontakt & Anfahrt', seoDescription: 'So erreichen Sie uns.' },
        ],
        deletePages: [],
      },
      { deletePages: [kontakt.id], summary: 'Und Kontakt gelöscht.' },
    );
    // Dritter Schritt löscht zusätzlich einen Entwurf (über die Korrektur-Runde nicht nötig – der Schritt davor ist schon „done“)
    await run('Bau alles um');
    const done = await finished();
    expect(done.tone, done.text).toBe('success');
    expect(await snapshot()).not.toBe(before);

    // Übersicht mit Sprungzielen und Knopf zum Zurücknehmen
    const v = await view();
    const changes = v.blocks.find((b) => b.title === 'Geändert in diesem Auftrag')!.rows!;
    expect(changes.map((r) => [r.label, r._to])).toEqual(expect.arrayContaining([['Neu', expect.stringMatching(/^\/pages\/\d+$/)], ['Produkte', `/pages/${produkte.id}`], ['1 Bild', '/media'], ['Karte', '/content-types/karte']]));
    expect(v.blocks.find((b) => b.type === 'actions')!.items!.map((i) => i.action)).toEqual(['zuruecknehmen']);

    expect((await act('zuruecknehmen')).json()).toMatchObject({ message: 'Der Auftrag ist zurückgenommen.' });
    // Alles wie vorher – auch das gelöschte Element mit seiner ID, seinen Einstellungen und an seiner Stelle
    expect(await snapshot()).toBe(before);
    expect(await byPath('/kontakt')).toMatchObject({ id: kontaktBefore.id, title: 'Kontakt', meta: kontaktBefore.meta });
    const after = await finished();
    expect(after).toMatchObject({ tone: 'info', text: expect.stringContaining('Zurückgenommen (') });
    expect((await act('zuruecknehmen')).statusCode).toBeGreaterThanOrEqual(400); // nicht zweimal

    // Der Verlauf bleibt – auch über einen Neustart (er liegt in der Datenbank)
    script({ summary: 'Nichts zu tun.' });
    await run('Zweiter Auftrag');
    await finished();
    const history = (await view()).blocks.find((b) => b.title === 'Frühere Aufträge')!;
    expect(history.rows).toMatchObject([{ prompt: 'Bau alles um', status: 'zurückgenommen' }]);
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS c FROM ext_ai_pages_runs').get() as { c: number }).c).toBe(2);
  });

  it('holt beim Zurücknehmen auch gelöschte Seiten aus dem Papierkorb zurück', async () => {
    await start();
    const kontakt = await byPath('/kontakt');
    await api('POST', `/api/admin/pages/${kontakt.id}/elements`, { type: 'text', data: { headline: 'Bleibt', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] } } });
    const before = (await elementsOf(kontakt.id)).map((e) => e.id);
    expect(before).toHaveLength(1);
    script({ deletePages: [kontakt.id], summary: 'Gelöscht.' });
    await run('Lösch Kontakt');
    expect((await finished()).text).toContain('Gelöscht: „Kontakt“');
    expect(await byPath('/kontakt')).toBeUndefined();
    expect((await api('GET', '/api/admin/trash')).json().entries).toHaveLength(1);

    expect((await act('zuruecknehmen')).statusCode).toBe(200);
    expect(await byPath('/kontakt')).toMatchObject({ id: kontakt.id, status: 'draft' });
    expect((await elementsOf(kontakt.id)).map((e) => e.id)).toEqual(before);
    expect((await api('GET', '/api/admin/trash')).json().entries).toEqual([]);
  });

  it('lässt beim Zurücknehmen stehen, was inzwischen veröffentlicht wurde, und schützt fremde Aufträge', async () => {
    await start();
    const produkte = await byPath('/produkte');
    script({ createPages: [page('Bleibt', ''), page('Geht', '')], summary: '' });
    await run('Zwei Seiten');
    await finished();
    const bleibt = await byPath('/bleibt');
    expect((await api('POST', `/api/admin/pages/${bleibt.id}/publish`, {})).statusCode).toBe(200);

    // Ein eingeschränkter Benutzer darf den Auftrag eines anderen nicht zurücknehmen
    const roleId = ((await api('POST', '/api/admin/roles', { name: 'KI im Bereich', permissions: ['pages.view', 'pages.edit', 'ext.ai-pages.generate'], pageMounts: [produkte.id] })).json() as { id: number }).id;
    await api('POST', '/api/admin/users', { name: 'Bereich', email: 'bereich@example.com', password: 'auch-geheim-456', roleIds: [roleId] });
    const limited = await t.login('bereich@example.com', 'auch-geheim-456');
    expect((await act('zuruecknehmen', undefined, limited)).statusCode).toBe(422);

    expect((await act('zuruecknehmen')).json()).toMatchObject({ message: expect.stringContaining('nicht alles') });
    expect((await finished()).text).toContain('Die Seite „Bleibt“ ist inzwischen veröffentlicht und bleibt.');
    expect(await byPath('/bleibt')).toBeTruthy();
    expect(await byPath('/geht')).toBeUndefined();
  });

  it('beachtet Rechte und Seitenbereiche', async () => {
    await start();
    const produkte = await byPath('/produkte');
    const about = await byPath('/ueber-uns');
    const kontakt = await byPath('/kontakt');
    const [faq] = await elementsOf(about.id);
    const role = async (name: string, permissions: string[], pageMounts: number[] = []) =>
      ((await api('POST', '/api/admin/roles', { name, permissions, pageMounts })).json() as { id: number }).id;
    const login = async (email: string, roleId: number) => {
      expect((await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds: [roleId] })).statusCode).toBe(200);
      return t.login(email, 'auch-geheim-456');
    };
    const KI = 'ext.ai-pages.generate';

    // Ohne das Recht der Extension: kein Zugang zum Bereich. Nur ansehen dürfen reicht nicht.
    const plain = await login('ohne@example.com', await role('Nur Seiten', ['pages.view', 'pages.create', 'pages.edit']));
    expect((await api('GET', MODULE, undefined, plain)).statusCode).toBe(403);
    const viewer = await login('schauen@example.com', await role('KI ohne Schreiben', ['pages.view', KI]));
    expect((await run('x', viewer)).statusCode).toBe(422);

    // Auf „/produkte“ beschränkt, ohne Medien-, Typen- und Löschrecht: Die KI sieht nur diesen Bereich und kann nur dort anlegen und ändern
    const limited = await login('bereich@example.com', await role('KI im Bereich', ['pages.view', 'pages.create', 'pages.edit', KI], [produkte.id]));
    const calls = script(
      {
        createImages: [{ alt: 'Bild', format: 'quer', svg: SVG }],
        createTypes: [{ key: 'neu', name: 'Neu', description: '', fields: [] }],
        createPages: [page('Oben'), page('Fremd', `seite:${about.id}`), page('Erlaubt', `seite:${produkte.id}`)],
        updatePages: [{ ...change, pageId: about.id, remove: [faq!.id] }],
        deletePages: [kontakt.id, produkte.id],
      },
      {},
    );
    expect((await run('Mach was', limited)).statusCode).toBe(200);
    const done = await finished(limited);
    expect(done.text).toContain('Neu als Entwurf: /produkte/erlaubt.');
    expect(done.text).toContain('„Oben“ wurde nicht angelegt');
    expect(done.text).toContain('„Fremd“ wurde nicht angelegt');
    expect(calls[0]!.user).toContain('/produkte/produkt-alpha');
    expect(calls[0]!.user).not.toContain('/ueber-uns');
    expect(calls[0]!.system).toContain('die oberste Ebene steht nicht zur Verfügung');
    expect(calls[0]!.system).toMatch(/Was nicht geht: .*Seiten löschen.*neue Bilder anlegen.*neue Elementtypen anlegen/);
    const log = calls[1]!.user;
    expect(log).toContain('Bild 1 nicht angelegt: du darfst keine Bilder anlegen');
    expect(log).toContain('Elementtyp „neu“ nicht angelegt: du darfst keine Inhaltstypen anlegen');
    expect(log).toContain(`Seite ${about.id} nicht geändert`);
    expect(log).toContain(`Seite ${kontakt.id} nicht gelöscht: du darfst keine Seiten löschen`);
    expect(await media()).toHaveLength(0);
    expect((await types()).some((x) => x.key === 'neu')).toBe(false);
    expect((await elementsOf(about.id)).map((e) => e.id)).toContain(faq!.id);
    expect((await allPages()).some((p) => ['Oben', 'Fremd'].includes(p.title))).toBe(false);
    expect(await byPath('/kontakt')).toBeTruthy();

    // Mit Löschrecht, aber im Bereich: Der Einstiegspunkt des eigenen Bereichs bleibt, fremde Seiten sowieso
    const cleaner = await login('loeschen@example.com', await role('KI mit Löschen', ['pages.view', 'pages.edit', 'pages.delete', KI], [kontakt.id]));
    const calls2 = script({ deletePages: [kontakt.id, about.id], createPages: [page('Neu')] }, {});
    await run('Lösch', cleaner);
    await finished(cleaner);
    expect(calls2[1]!.user).toContain(`Seite ${kontakt.id} nicht gelöscht: das ist der Einstiegspunkt deines Bereichs`);
    expect(calls2[1]!.user).toContain(`Seite ${about.id} nicht gelöscht: gibt es nicht`);
    expect(calls2[0]!.system).toContain('neue Seiten anlegen'); // ohne pages.create
    expect((await allPages()).some((p) => p.title === 'Neu')).toBe(false);
    expect(await byPath('/kontakt')).toBeTruthy();
  });
});

describe('Seiten-Assistent: Zugang wählen', () => {
  const bin = () => '/usr/local/bin/claude';
  const none = () => null;

  it('entscheidet ohne Auswahl selbst: Schlüssel vor Claude Code', () => {
    expect(chooseAccess({ hasKey: true, findBin: bin })).toEqual({ kind: 'api' });
    expect(chooseAccess({ via: null, hasKey: false, findBin: bin })).toEqual({ kind: 'claude-code', bin: '/usr/local/bin/claude' });
    expect(chooseAccess({ hasKey: false, findBin: none })).toMatchObject({ kind: null });
  });

  it('hält sich an die Einstellung – auch wenn der andere Zugang da wäre', () => {
    expect(chooseAccess({ via: 'claude-code', hasKey: true, findBin: bin })).toEqual({ kind: 'claude-code', bin: '/usr/local/bin/claude' });
    expect(chooseAccess({ via: 'api', hasKey: true, findBin: bin })).toEqual({ kind: 'api' });
    // Fehlt der gewählte Zugang, wird nicht still der andere genommen – die Meldung sagt, was zu tun ist
    const noKey = chooseAccess({ via: 'api', hasKey: false, findBin: bin });
    expect(noKey).toMatchObject({ kind: null });
    expect((noKey as { reason: string }).reason).toContain('kein API-Schlüssel eingetragen');
    const noBin = chooseAccess({ via: 'claude-code', hasKey: true, findBin: none });
    expect((noBin as { reason: string }).reason).toContain('nicht gefunden');
  });
});

describe('Seiten-Assistent: weitere Anbieter', () => {
  const schema = { type: 'object', additionalProperties: false, required: ['summary'], properties: { summary: { type: 'string' } } };
  const input = { model: '', system: 'Anweisung', user: 'Auftrag', schema };
  let server: http.Server | null = null;
  afterEach(() => server?.close());
  /** Ein Stellvertreter für die Schnittstelle des Anbieters: merkt sich die Anfragen und antwortet der Reihe nach */
  async function fake(replies: { status: number; body: unknown }[]) {
    const calls: { url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        calls.push({ url: req.url ?? '', headers: req.headers, body: (raw ? JSON.parse(raw) : {}) as Record<string, unknown> });
        const reply = replies[Math.min(calls.length, replies.length) - 1]!;
        res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, calls };
  }

  it('wählt den Anbieter nach der Einstellung und sagt, was noch fehlt', () => {
    const base = { hasKey: true, findBin: () => null, findCodex: () => '/usr/local/bin/codex' };
    expect(chooseAccess({ ...base, via: 'openai', modelName: 'modell-x' })).toEqual({ kind: 'openai' });
    expect(chooseAccess({ ...base, via: 'gemini', modelName: 'modell-y' })).toEqual({ kind: 'gemini' });
    expect((chooseAccess({ ...base, via: 'openai' }) as { reason: string }).reason).toContain('Name des Modells');
    expect((chooseAccess({ ...base, via: 'gemini', hasKey: false, modelName: 'm' }) as { reason: string }).reason).toContain('kein API-Schlüssel');
    // Anderer Anbieter: Adresse und Modell – ein Schlüssel ist nicht Pflicht (lokale Modelle)
    expect(chooseAccess({ ...base, hasKey: false, via: 'compatible', baseUrl: 'http://localhost:11434/v1', modelName: 'llama' })).toEqual({ kind: 'compatible' });
    expect((chooseAccess({ ...base, via: 'compatible', baseUrl: 'ftp://x', modelName: 'm' }) as { reason: string }).reason).toContain('Adresse');
    expect(chooseAccess({ ...base, via: 'codex' })).toEqual({ kind: 'codex', bin: '/usr/local/bin/codex' });
    expect((chooseAccess({ ...base, via: 'codex', findCodex: () => null }) as { reason: string }).reason).toContain('nicht gefunden');
  });

  it('fragt OpenAI-kompatible Anbieter und fällt auf ein einfacheres Antwortformat zurück', async () => {
    const { base, calls } = await fake([
      { status: 400, body: { error: { message: 'response_format json_schema is not supported' } } },
      { status: 200, body: { choices: [{ finish_reason: 'stop', message: { content: 'Gern: {"summary":"Hallo"}' } }] } },
    ]);
    expect(await ask(openAiRequest({ apiKey: 'geheim', baseUrl: `${base}/`, model: 'modell-x', label: 'Der Anbieter', net }), input)).toEqual({ summary: 'Hallo' });
    expect(calls.map((c) => c.url)).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
    expect(calls[0]!.headers.authorization).toBe('Bearer geheim');
    expect(calls[0]!.body).toMatchObject({ model: 'modell-x', response_format: { type: 'json_schema' } });
    expect(calls[1]!.body).toMatchObject({ response_format: { type: 'json_object' } });
    // Das Schema steht in der Anweisung – auch Anbieter ohne Antwortformat wissen so, was verlangt ist
    expect(JSON.stringify(calls[1]!.body.messages)).toContain('summary');
  });

  it('erklärt Fehler der Anbieter verständlich', async () => {
    const one = async (status: number, body: unknown = { error: { message: 'nope' } }) => {
      const { base } = await fake([{ status, body }]);
      const err = await ask(openAiRequest({ apiKey: 'k', baseUrl: base, model: 'modell-x', label: 'OpenAI', net }), input).catch((e: unknown) => e);
      server?.close();
      expect(err).toBeInstanceOf(GenerateError);
      return (err as Error).message;
    };
    expect(await one(401)).toContain('API-Schlüssel abgelehnt');
    expect(await one(404)).toContain('modell-x');
    expect(await one(429)).toContain('Anfragelimit');
    expect(await one(200, { choices: [{ finish_reason: 'length', message: { content: '{"summ' } }] })).toContain('zu lang');
    const unreachable = await ask(openAiRequest({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm', label: 'Der Anbieter', net }), input).catch((e: unknown) => e);
    expect((unreachable as Error).message).toContain('Keine Verbindung');
  });

  it('fragt Gemini über dessen eigene Schnittstelle', async () => {
    const { base, calls } = await fake([{ status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'denke', thought: true }, { text: '{"summary":"Hallo"}' }] } }] } }]);
    expect(await ask(geminiRequest({ apiKey: 'geheim', model: 'modell-y', baseUrl: base, net }), input)).toEqual({ summary: 'Hallo' });
    expect(calls[0]!.url).toBe('/v1/models/modell-y:generateContent');
    expect(calls[0]!.headers['x-goog-api-key']).toBe('geheim');
    expect(JSON.stringify(calls[0]!.body.systemInstruction)).toContain('Anweisung');
    server?.close();
    const blocked = await fake([{ status: 200, body: { promptFeedback: { blockReason: 'SAFETY' } } }]);
    expect(((await ask(geminiRequest({ apiKey: 'k', model: 'm', baseUrl: blocked.base, net }), input).catch((e: unknown) => e)) as Error).message).toContain('abgelehnt');
  });

  it('kennt im Editor jeden schreibbaren Typ – auch wenn es mehr gibt, als ein freier Auftrag auf einmal anbietet', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ key: `typ-${i}`, name: `Typ ${i}`, kind: 'element', fields: [{ key: 'titel', label: 'Titel', type: 'text' }] })) as unknown as ContentTypeDef[];
    expect(usableTypes(many)).toHaveLength(10);
    expect(usableTypes(many, 'element', Infinity)).toHaveLength(14);
  });

  it('listet die Modelle des Anbieters auf – ohne die, die keine Texte schreiben', async () => {
    const openai = await fake([{ status: 200, body: { data: [{ id: 'alt', created: 1 }, { id: 'text-embedding-x', created: 9 }, { id: 'neu', created: 5 }, { id: 'whisper-1', created: 7 }] } }]);
    expect(await listModels('compatible', { apiKey: 'geheim', baseUrl: openai.base, net })).toEqual([{ value: 'neu', label: 'neu' }, { value: 'alt', label: 'alt' }]);
    expect(openai.calls[0]).toMatchObject({ url: '/v1/models', headers: { authorization: 'Bearer geheim' } });
    server?.close();
    const gemini = await fake([{ status: 200, body: { models: [{ name: 'models/schreibt', displayName: 'Schreibt', supportedGenerationMethods: ['generateContent'] }, { name: 'models/bettet-ein', supportedGenerationMethods: ['embedContent'] }] } }]);
    expect(await listModels('gemini', { apiKey: 'geheim', baseUrl: gemini.base, net })).toEqual([{ value: 'schreibt', label: 'Schreibt' }]);
    expect(gemini.calls[0]!.headers['x-goog-api-key']).toBe('geheim');
    server?.close();
    const denied = await fake([{ status: 401, body: { error: { message: 'bad key' } } }]);
    expect(((await listModels('compatible', { apiKey: 'x', baseUrl: denied.base, net }).catch((e: unknown) => e)) as Error).message).toContain('API-Schlüssel abgelehnt');
    // Claude Code nennt seine Stufen; Codex führt seine Liste in einer Datei – interne Modelle bleiben weg
    expect((await listModels('claude-code')).length).toBeGreaterThan(0);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
    const before = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    try {
      expect(await listModels('codex')).toEqual([]);
      fs.writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'schnell', display_name: 'Schnell', description: 'Für einfache Aufgaben.', visibility: 'list' }, { slug: 'intern', display_name: 'Intern', visibility: 'hide' }] }));
      expect(await listModels('codex')).toEqual([{ value: 'schnell', label: 'Schnell – Für einfache Aufgaben' }]);
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = before;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('gibt die Liste über das Backend heraus – auch mit noch ungespeicherten Angaben', async () => {
    t = await createTestApp({ demo: true, extensions: [aiPages] });
    expect((await api('POST', '/api/admin/extensions/ai-pages/enable')).statusCode).toBe(200);
    const { base, calls } = await fake([{ status: 200, body: { data: [{ id: 'modell-a' }] } }]);
    const res = await api('POST', '/api/ext/ai-pages/models', { via: 'compatible', apiKey: 'frisch', baseUrl: base });
    expect(res.json()).toEqual({ kind: 'compatible', models: [{ value: 'modell-a', label: 'modell-a' }], error: null });
    expect(calls[0]!.headers.authorization).toBe('Bearer frisch');
    // Fehlt etwas, sagt die Antwort, was – statt eines Fehlers
    expect((await api('POST', '/api/ext/ai-pages/models', { via: 'openai', apiKey: '' })).json()).toMatchObject({ kind: null, models: [] });
  });

  it('ruft Codex ohne Werkzeuge in einer nur lesenden Sandbox auf', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-codex-'));
    const bin = path.join(dir, 'codex');
    const script = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      'const args = process.argv.slice(2);',
      "let input = '';",
      "process.stdin.on('data', (c) => (input += c));",
      "process.stdin.on('end', () => {",
      "  fs.writeFileSync(path.join(__dirname, 'call.json'), JSON.stringify({ args, input, files: fs.readdirSync(process.cwd()) }));",
      `  fs.writeFileSync(args[args.indexOf('-o') + 1], ${JSON.stringify('{"summary":"Hallo"}')});`,
      '});',
    ].join('\n');
    fs.writeFileSync(bin, script, { mode: 0o755 });
    try {
      expect(await ask(codexRequest(bin, 'modell-z'), { ...input, user: 'Auftrag $(touch gehackt)' })).toEqual({ summary: 'Hallo' });
      const call = JSON.parse(fs.readFileSync(path.join(dir, 'call.json'), 'utf8')) as { args: string[]; input: string; files: string[] };
      const after = (flag: string) => call.args[call.args.indexOf(flag) + 1];
      expect(call.args[0]).toBe('exec');
      expect(after('--sandbox')).toBe('read-only');
      expect(call.args).toEqual(expect.arrayContaining(['--ephemeral', '--ignore-user-config', '--ignore-rules']));
      expect(call.args.filter((a, i) => call.args[i - 1] === '--disable')).toEqual(expect.arrayContaining(['shell_tool', 'unified_exec', 'browser_use', 'computer_use', 'apps', 'plugins']));
      expect(after('-m')).toBe('modell-z');
      // Der Auftrag kommt über die Eingabe, nie als Argument; gearbeitet wird in einem leeren Ordner, der danach weg ist
      expect(call.input).toContain('Auftrag $(touch gehackt)');
      expect(call.args.join(' ')).not.toContain('gehackt');
      expect(call.files).toEqual([]);
      expect(fs.existsSync(path.dirname(after('-o')!))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Seiten-Assistent: Zugang über Claude Code', () => {
  // Ein Stellvertreter für das Programm „claude“: schreibt seine Argumente und die Eingabe mit und antwortet wie das Original
  let dir: string;
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  function fakeClaude(reply: string) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
    const bin = path.join(dir, 'claude');
    const script = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "let input = '';",
      "process.stdin.on('data', (c) => (input += c));",
      "process.stdin.on('end', () => {",
      "  fs.writeFileSync(path.join(__dirname, 'call.json'), JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd(), files: fs.readdirSync(process.cwd()) }));",
      `  process.stdout.write(${JSON.stringify(reply)});`,
      '});',
    ].join('\n');
    fs.writeFileSync(bin, script, { mode: 0o755 });
    return bin;
  }
  const schema = { type: 'object', additionalProperties: false, required: ['summary'], properties: { summary: { type: 'string' } } };
  const question = (bin: string, model = '') => ask(claudeCodeRequest(bin), { model, system: 'Anweisung', user: 'Auftrag $(touch gehackt) `id`', schema });

  it('ruft das Programm ohne Werkzeuge und ohne Shell auf und liest die strukturierte Antwort', async () => {
    const bin = fakeClaude(JSON.stringify({ type: 'result', is_error: false, result: 'ok', structured_output: { summary: 'Hallo' } }));
    expect(await question(bin, 'claude-sonnet-5-5')).toEqual({ summary: 'Hallo' });

    const call = JSON.parse(fs.readFileSync(path.join(dir, 'call.json'), 'utf8')) as { args: string[]; input: string; cwd: string; files: string[] };
    const after = (flag: string) => call.args[call.args.indexOf(flag) + 1];
    expect(call.args).toEqual(expect.arrayContaining(['-p', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']));
    expect(after('--tools')).toBe(''); // keine Werkzeuge
    expect(after('--output-format')).toBe('json');
    expect(after('--model')).toBe('sonnet');
    expect(after('--system-prompt')).toBe('Anweisung');
    expect(JSON.parse(after('--json-schema')!)).toEqual(schema);
    // Der Auftrag kommt über die Eingabe, nicht als Argument – und wird nirgends als Befehl ausgewertet
    expect(call.input).toBe('Auftrag $(touch gehackt) `id`');
    expect(call.args.join(' ')).not.toContain('gehackt');
    // Läuft in einem eigenen, leeren Ordner, der danach wieder weg ist
    expect(call.files).toEqual([]);
    expect(fs.existsSync(call.cwd)).toBe(false);
  });

  it('nennt ohne Modellauswahl kein Modell und versteht auch eine Antwort als reinen Text', async () => {
    const bin = fakeClaude(JSON.stringify({ is_error: false, result: 'Hier: {"summary":"Nur Text"} – fertig.' }));
    expect(await question(bin)).toEqual({ summary: 'Nur Text' });
    expect((JSON.parse(fs.readFileSync(path.join(dir, 'call.json'), 'utf8')) as { args: string[] }).args).not.toContain('--model');
  });

  it('erklärt fehlende Anmeldung, Fehler und ein fehlendes Programm verständlich', async () => {
    const signedOut = await question(fakeClaude(JSON.stringify({ is_error: true, result: 'Invalid API key · Please run /login' }))).catch((e: unknown) => e);
    expect(signedOut).toBeInstanceOf(GenerateError);
    expect((signedOut as Error).message).toContain('nicht angemeldet');
    fs.rmSync(dir, { recursive: true, force: true });

    const limit = await question(fakeClaude(JSON.stringify({ is_error: true, result: 'Claude usage limit reached. Your limit will reset at 3pm.' }))).catch((e: unknown) => e);
    expect((limit as Error).message).toContain('usage limit reached');
    fs.rmSync(dir, { recursive: true, force: true });

    expect(await question(fakeClaude('kein json')).catch((e: unknown) => e)).toBeInstanceOf(GenerateError);
    expect(((await question(path.join(dir, 'gibt-es-nicht')).catch((e: unknown) => e)) as Error).message).toContain('nicht gefunden');
  });
});
