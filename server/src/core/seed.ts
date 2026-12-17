import type { DB } from '../db/connection';
import { now } from '../db/connection';
import type { AppContext } from './context';
import { normalizeData, type FieldDef } from '../content/fields';

/**
 * Rollen einer neuen Installation. `ext.ai-pages.help` ist das Recht für den Hilfs-Assistenten unter „Infos“ (Extension
 * „ai-pages“) – wie bis 0.8 für alle; bestehende Installationen bekommen es beim ersten Start von der Extension.
 */
export const DEFAULT_ROLES = [
  {
    name: 'Administrator',
    description: 'Darf alles – inklusive Benutzer, Rollen und Systemeinstellungen.',
    permissions: ['*'],
    system: true,
  },
  {
    name: 'Redaktion',
    description: 'Pflegt und veröffentlicht Seiten und Medien.',
    permissions: ['pages.view', 'pages.create', 'pages.edit', 'pages.publish', 'pages.delete', 'records.edit', 'records.publish', 'media.view', 'media.manage', 'stats.view', 'ext.ai-pages.help'],
    system: false,
  },
  {
    name: 'Autor',
    description: 'Schreibt Inhalte, darf aber nicht veröffentlichen oder löschen.',
    permissions: ['pages.view', 'pages.create', 'pages.edit', 'records.edit', 'media.view', 'media.manage', 'ext.ai-pages.help'],
    system: false,
  },
];

export function seedRoles(db: DB): number {
  const ts = now();
  const stmt = db.prepare(
    'INSERT INTO roles (name, description, permissions, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  let adminId = 0;
  for (const r of DEFAULT_ROLES) {
    const res = stmt.run(r.name, r.description, JSON.stringify(r.permissions), r.system ? 1 : 0, ts, ts);
    if (r.system) adminId = Number(res.lastInsertRowid);
  }
  return adminId;
}

const STARTER_TYPES: { key: string; name: string; description: string; icon: string; group: string; fields: FieldDef[] }[] = [
  {
    key: 'hero',
    group: 'Einstieg',
    name: 'Hero',
    description: 'Großer Einstieg mit Headline, Bild und Button.',
    icon: 'FlagBanner',
    fields: [
      { key: 'headline', label: 'Headline', type: 'text', required: true, maxLength: 120 },
      { key: 'subline', label: 'Subline', type: 'textarea', maxLength: 400 },
      { key: 'image', label: 'Bild', type: 'media' },
      { key: 'ctaLabel', label: 'Button-Text', type: 'text', maxLength: 40 },
      { key: 'ctaLink', label: 'Button-Link', type: 'link' },
    ],
  },
  {
    key: 'text',
    group: 'Text',
    name: 'Text',
    description: 'Fließtext mit optionaler Überschrift.',
    icon: 'TextAa',
    fields: [
      { key: 'headline', label: 'Überschrift', type: 'text' },
      { key: 'body', label: 'Text', type: 'richtext', required: true },
    ],
  },
  {
    key: 'text-image',
    group: 'Text',
    name: 'Text & Bild',
    description: 'Text neben einem Bild.',
    icon: 'Article',
    fields: [
      { key: 'headline', label: 'Überschrift', type: 'text' },
      { key: 'body', label: 'Text', type: 'richtext' },
      { key: 'image', label: 'Bild', type: 'media', required: true },
      {
        key: 'imagePosition',
        label: 'Bildposition',
        type: 'select',
        options: [
          { value: 'left', label: 'Links' },
          { value: 'right', label: 'Rechts' },
        ],
      },
    ],
  },
  {
    key: 'faq',
    group: 'Text',
    name: 'FAQ',
    description: 'Fragen und Antworten als Akkordeon.',
    icon: 'Question',
    fields: [
      { key: 'headline', label: 'Überschrift', type: 'text' },
      {
        key: 'items',
        label: 'Fragen',
        type: 'repeater',
        required: true,
        fields: [
          { key: 'question', label: 'Frage', type: 'text', required: true },
          { key: 'answer', label: 'Antwort', type: 'textarea', required: true },
        ],
      },
    ],
  },
  {
    key: 'gallery',
    group: 'Medien',
    name: 'Galerie',
    description: 'Mehrere Bilder mit Bildunterschrift.',
    icon: 'Images',
    fields: [
      { key: 'headline', label: 'Überschrift', type: 'text' },
      {
        key: 'images',
        label: 'Bilder',
        type: 'repeater',
        fields: [
          { key: 'image', label: 'Bild', type: 'media', required: true },
          { key: 'caption', label: 'Bildunterschrift', type: 'text' },
        ],
      },
    ],
  },
  {
    key: 'columns',
    group: 'Layout',
    name: 'Zwei Spalten',
    description: 'Zwei Spalten, in die du beliebige andere Elemente setzt.',
    icon: 'Columns',
    fields: [
      { key: 'left', label: 'Linke Spalte', type: 'blocks' },
      { key: 'right', label: 'Rechte Spalte', type: 'blocks' },
    ],
  },
  {
    key: 'cta',
    group: 'Marketing',
    name: 'Call to Action',
    description: 'Auffälliger Block mit einer klaren Handlungsaufforderung.',
    icon: 'Megaphone',
    fields: [
      { key: 'title', label: 'Titel', type: 'text', required: true },
      { key: 'text', label: 'Text', type: 'textarea' },
      { key: 'buttonLabel', label: 'Button-Text', type: 'text' },
      { key: 'link', label: 'Link', type: 'link' },
      {
        key: 'tone',
        label: 'Farbe',
        type: 'select',
        options: [
          { value: 'brand', label: 'Markenfarbe' },
          { value: 'light', label: 'Hell' },
          { value: 'dark', label: 'Dunkel' },
        ],
      },
    ],
  },
];

export function seedContentTypes(ctx: AppContext) {
  for (const t of STARTER_TYPES) ctx.contentTypes.create(t.key, t);
}

const doc = (...paragraphs: string[]) => ({
  type: 'doc',
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

export function seedDemoPages(ctx: AppContext, userId: number) {
  const { pages, elements } = ctx;
  const add = (pageId: number, type: string, data: Record<string, unknown>) =>
    elements.create(pageId, type, normalizeData(ctx.contentTypes.require(type).fields, data, ctx.values), undefined, userId);
  const publish = (id: number, extra: Parameters<typeof pages.update>[1] = {}) =>
    pages.update(id, { status: 'published', ...extra }, userId);

  const home = pages.create({ parentId: null, title: 'Startseite', slug: 'start', kind: 'page' }, userId);
  publish(home.id, { isHome: true, meta: { seoTitle: 'Willkommen', seoDescription: 'Unsere neue Website.' } });
  add(home.id, 'hero',
    { headline: 'Schön, dass du da bist.', subline: 'Diese Seite kommt aus Elysium CMS – headless ausgeliefert als JSON.', image: null, ctaLabel: 'Zu den Produkten', ctaLink: null },
  );
  add(home.id, 'text', { headline: 'Was wir machen', body: doc('Hier steht ein Einleitungstext. Bearbeite ihn im Backend unter Seiten → Startseite.') });

  const products = pages.create({ parentId: home.id, title: 'Produkte', kind: 'page' }, userId);
  publish(products.id);
  add(products.id, 'text', { headline: 'Unsere Produkte', body: doc('Eine Übersicht über alles, was wir anbieten.') });
  // Hero-Button auf die Produktseite zeigen lassen
  const [hero] = elements.forPage(home.id);
  elements.update(hero.id, { data: { ...hero.data, ctaLink: { type: 'page', pageId: products.id, newTab: false } } }, userId);

  for (const title of ['Produkt Alpha', 'Produkt Beta']) {
    const p = pages.create({ parentId: products.id, title, kind: 'page' }, userId);
    publish(p.id);
    add(p.id, 'text', { headline: title, body: doc(`Beschreibung für ${title}.`) });
  }

  const about = pages.create({ parentId: home.id, title: 'Über uns', kind: 'page' }, userId);
  publish(about.id);
  add(about.id, 'faq',
    {
      headline: 'Häufige Fragen',
      items: [
        { question: 'Seit wann gibt es euch?', answer: 'Seit heute – das ist eine Beispielseite.' },
        { question: 'Wie erreiche ich euch?', answer: 'Über die Kontaktseite.' },
      ],
    },
  );

  pages.create({ parentId: home.id, title: 'Kontakt', kind: 'page' }, userId); // bleibt Entwurf

  for (const title of ['Impressum', 'Datenschutz']) {
    const p = pages.create({ parentId: home.id, title, kind: 'page' }, userId);
    publish(p.id, { hiddenInNav: true });
    add(p.id, 'text', { headline: title, body: doc('Bitte rechtliche Angaben ergänzen.') });
  }

  const folder = pages.create({ parentId: null, title: 'Ablage', slug: 'ablage', kind: 'folder' }, userId);
  pages.update(folder.id, { hiddenInNav: true }, userId);
}
