import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { placeholderData, type FieldDef } from '../src/content/fields';

/** Neue Elemente aus der Vorschau des visuellen Editors: mit Platzhaltertexten, damit sie sofort zu sehen sind */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown) => t.req({ method: method as 'GET', url, payload: payload as object, cookie: t.token });

describe('Platzhalter für neue Elemente', () => {
  it('belegt Texte vor und lässt alles andere leer', () => {
    const fields: FieldDef[] = [
      { key: 'headline', label: 'Überschrift', type: 'text' },
      { key: 'kurz', label: 'Ein ziemlich langer Feldname', type: 'text', maxLength: 10 },
      { key: 'intro', label: 'Einleitung', type: 'textarea' },
      { key: 'body', label: 'Text', type: 'richtext' },
      { key: 'image', label: 'Bild', type: 'media', required: true },
      { key: 'link', label: 'Link', type: 'link' },
      { key: 'dark', label: 'Dunkel', type: 'boolean' },
      { key: 'items', label: 'Einträge', type: 'repeater', fields: [{ key: 'question', label: 'Frage', type: 'text' }, { key: 'answer', label: 'Antwort', type: 'richtext' }] },
      { key: 'one', label: 'Einer', type: 'repeater', maxItems: 1, fields: [{ key: 'name', label: 'Name', type: 'text' }] },
    ];
    const data = placeholderData(fields) as Record<string, any>;
    expect(data.headline).toBe('Überschrift');
    expect(data.kurz).toBe('Ein ziemli');
    expect(data.intro).toMatch(/^Hier steht dein Text/);
    expect(data.body.content[0].content[0].text).toMatch(/^Hier steht dein Text/);
    expect(data.image).toBeNull();
    expect(data.link).toEqual({ type: 'url', url: '/', newTab: false });
    expect(data.dark).toBe(false);
    expect(data.items).toHaveLength(2);
    expect(data.items[0].question).toBe('Frage');
    expect(data.one).toHaveLength(1);
  });

  it('legt ein Element mit Platzhaltern an – auch wenn Pflichtfelder (z. B. ein Bild) noch fehlen', async () => {
    t = await createTestApp();
    const created = await api('POST', '/api/admin/content-types', {
      key: 'teaser',
      name: 'Teaser',
      kind: 'element',
      fields: [
        { key: 'headline', label: 'Überschrift', type: 'text', required: true },
        { key: 'image', label: 'Bild', type: 'media', required: true },
        { key: 'points', label: 'Punkte', type: 'repeater', fields: [{ key: 'text', label: 'Punkt', type: 'text' }] },
      ],
    });
    expect(created.statusCode, created.body).toBe(200);
    const page = (await api('POST', '/api/admin/pages', { title: 'Seite', parentId: null })).json() as { id: number };

    const empty = await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'teaser' });
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json().data).toMatchObject({ headline: '', image: null, points: [] });

    const filled = await api('POST', `/api/admin/pages/${page.id}/elements`, { type: 'teaser', index: 0, placeholders: true });
    expect(filled.statusCode, filled.body).toBe(200);
    const data = filled.json().data as { headline: string; image: null; points: { _uid: string; text: string }[] };
    expect(data.headline).toBe('Überschrift');
    expect(data.image).toBeNull();
    expect(data.points.map((p) => p.text)).toEqual(['Punkt', 'Punkt']);
    expect(data.points.every((p) => typeof p._uid === 'string' && p._uid.length > 0)).toBe(true);

    // Reihenfolge: das Element mit Platzhaltern steht an der gewünschten Stelle (vorn)
    const detail = (await api('GET', `/api/admin/pages/${page.id}`)).json() as { elements: { id: number }[] };
    expect(detail.elements.map((e) => e.id)).toEqual([filled.json().id, empty.json().id]);
  });
});
