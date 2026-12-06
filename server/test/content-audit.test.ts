import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { exportContent, importContent } from '../src/content/transfer';

/**
 * Inhalte: Seitenbereiche, Veröffentlichungsrecht und Auslieferung – Fälle aus der Sicherheitsprüfung von 0.6.1.
 * Jeder Block hält fest, was ein Benutzer mit eingeschränkten Rechten *nicht* (mehr) schafft.
 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie = t.token) =>
  t.req({ method, url, payload: payload as object, cookie });
const pub = (url: string) => t.req({ method: 'GET', url });
const doc = (s: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: s }] }] });

async function page(title: string, parentId: number | null = null, cookie = t.token) {
  const res = await api('POST', '/api/admin/pages', { title, parentId }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number; slug: string; path: string };
}
async function role(name: string, permissions: string[], pageMounts: number[] = []) {
  const res = await api('POST', '/api/admin/roles', { name, permissions, pageMounts });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number }).id;
}
async function user(email: string, roleIds: number[]) {
  const res = await api('POST', '/api/admin/users', { name: email, email, password: 'auch-geheim-456', roleIds });
  expect(res.statusCode, res.body).toBe(200);
  return { id: (res.json() as { id: number }).id, token: await t.login(email, 'auch-geheim-456') };
}
async function textEl(pageId: number, headline: string, cookie = t.token) {
  const res = await api('POST', `/api/admin/pages/${pageId}/elements`, { type: 'text', data: { headline, body: doc(headline) } }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number };
}
async function languages() {
  const site = (await api('GET', '/api/admin/settings')).json() as Record<string, unknown>;
  const res = await api('PUT', '/api/admin/settings', { ...site, languages: [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }] });
  expect(res.statusCode, res.body).toBe(200);
}
async function trashEntry(title: string, cookie = t.token) {
  const list = (await api('GET', '/api/admin/trash', undefined, cookie)).json() as { entries: { id: number; title: string }[] };
  return list.entries.find((e) => e.title === title)!;
}

describe('Papierkorb und Seitenbereiche (CONT-1)', () => {
  it('holt eine Seite nicht außerhalb des eigenen Bereichs zurück, wenn ihr alter Platz weg ist', async () => {
    t = await createTestApp();
    const mount = await page('Bereich');
    await api('PATCH', `/api/admin/pages/${mount.id}`, { status: 'published' });
    const r = await role('Bereichs-Chef', ['pages.view', 'pages.create', 'pages.edit', 'pages.publish', 'pages.delete'], [mount.id]);
    const u = await user('chef@example.com', [r]);
    const parent = await page('Eltern', mount.id, u.token);
    const child = await page('Kind', parent.id, u.token);
    await textEl(child.id, 'Inhalt vom Bereichs-Chef', u.token);
    expect((await api('PATCH', `/api/admin/pages/${parent.id}`, { status: 'published' }, u.token)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/pages/${child.id}`, { status: 'published' }, u.token)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/pages/${child.id}`, undefined, u.token)).statusCode).toBe(200);
    // Der alte Platz wird ein Link – dort kann die Seite nicht mehr hin
    expect((await api('PATCH', `/api/admin/pages/${parent.id}`, { kind: 'link', meta: { linkUrl: 'https://example.com' } }, u.token)).statusCode).toBe(200);

    const entry = await trashEntry('Kind', u.token);
    const res = await api('POST', `/api/admin/trash/${entry.id}/restore`, {}, u.token);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().message).toContain('außerhalb deines Bereichs');
    // Nichts ist passiert: die Seite liegt weiter im Papierkorb, öffentlich gibt es sie nicht
    expect(t.ctx.pages.get(child.id)).toBeNull();
    expect((await pub('/page/kind')).statusCode).toBe(404);
    expect(await trashEntry('Kind', u.token)).toBeTruthy();

    // Wer auf den ganzen Seitenbaum zugreift, holt sie auf die oberste Ebene zurück (wie bisher)
    const admin = await api('POST', `/api/admin/trash/${entry.id}/restore`, {});
    expect(admin.statusCode, admin.body).toBe(200);
    expect(admin.json()).toMatchObject({ moved: true });
  });

  it('holt eine Seite im eigenen Bereich wie gewohnt an ihren alten Platz zurück', async () => {
    t = await createTestApp();
    const mount = await page('Bereich');
    const r = await role('Bereich', ['pages.view', 'pages.create', 'pages.edit', 'pages.delete'], [mount.id]);
    const u = await user('b@example.com', [r]);
    const child = await page('Kind', mount.id, u.token);
    expect((await api('DELETE', `/api/admin/pages/${child.id}`, undefined, u.token)).statusCode).toBe(200);
    const res = await api('POST', `/api/admin/trash/${(await trashEntry('Kind', u.token)).id}/restore`, {}, u.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ moved: false, path: '/bereich/kind' });
  });
});

describe('Übersetzungsentwürfe bleiben Entwurf (CONT-2)', () => {
  it('liefert bei Sprach-Fallback den Originaltext statt übersetzter Entwürfe', async () => {
    t = await createTestApp();
    await languages();
    const p = await page('Produkte');
    const el = await textEl(p.id, 'Deutscher Text');
    // Wie nach „Seite übersetzen“: Elemente übersetzt, die Übersetzung der Seite bleibt Entwurf
    expect((await api('PUT', `/api/admin/pages/${p.id}/translations/en`, { title: 'Products', slug: 'products', status: 'draft', meta: {} })).statusCode).toBe(200);
    expect((await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'UNREVIEWED DRAFT EN', body: doc('draft') } })).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/pages/${p.id}/publish`, {})).statusCode).toBe(200);

    const res = await pub('/page/en/produkte');
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('UNREVIEWED DRAFT EN');
    expect(res.body).toContain('Deutscher Text');
    const search = await pub('/api/delivery/search?q=UNREVIEWED&lang=en');
    expect(search.json()).toMatchObject({ total: 0 });

    // Erst die veröffentlichte Übersetzung zeigt die übersetzten Texte
    expect((await api('PUT', `/api/admin/pages/${p.id}/translations/en`, { title: 'Products', slug: 'products', status: 'published', meta: {} })).statusCode).toBe(200);
    const translated = await pub('/page/en/products');
    expect(translated.statusCode).toBe(200);
    expect(translated.body).toContain('UNREVIEWED DRAFT EN');
  });
});

describe('Geplante Veröffentlichungen (CONT-3, AUTH-5, AUTH-6)', () => {
  const soon = () => new Date(Date.now() + 60_000).toISOString();
  async function newsType() {
    const ct = await api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'title', label: 'Titel', type: 'text' }] });
    expect(ct.statusCode, ct.body).toBe(200);
  }
  async function scheduled(items: { kind: 'page' | 'record'; id: number }[]) {
    const rel = (await api('POST', '/api/admin/releases', { name: 'Montag' })).json() as { id: number };
    for (const item of items) expect((await api('POST', `/api/admin/releases/${rel.id}/items`, item)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/releases/${rel.id}/schedule`, { publishAt: soon() })).statusCode).toBe(200);
    return rel.id;
  }
  const due = async (id: number) => {
    t.ctx.db.prepare('UPDATE releases SET publish_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    await t.ctx.jobs.get('releases')!();
  };

  it('Seiten in einer geplanten Veröffentlichung ändert bis zum Termin nur, wer veröffentlichen darf', async () => {
    t = await createTestApp();
    await languages();
    const p = await page('Kampagne');
    const el = await textEl(p.id, 'Freigegebener Text');
    const other = await page('Anderes');
    const u = await user('r@example.com', [await role('Schreiber', ['pages.view', 'pages.edit'])]);
    const rel = await scheduled([{ kind: 'page', id: p.id }]);

    const blocked = [
      await api('POST', `/api/admin/pages/${p.id}/elements`, { type: 'text', data: { headline: 'UNREVIEWED EDITOR TEXT', body: doc('x') } }, u.token),
      await api('PATCH', `/api/admin/elements/${el.id}`, { data: { headline: 'UNREVIEWED EDITOR TEXT', body: doc('x') } }, u.token),
      await api('DELETE', `/api/admin/elements/${el.id}`, undefined, u.token),
      await api('PATCH', `/api/admin/pages/${p.id}`, { title: 'Umbenannt' }, u.token),
      await api('PUT', `/api/admin/pages/${p.id}/translations/en`, { title: 'Campaign', slug: 'campaign', status: 'draft', meta: {} }, u.token),
      await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'EN', body: doc('en') } }, u.token),
      await api('POST', `/api/admin/elements/${el.id}/move`, { pageId: other.id, index: 0 }, u.token),
    ];
    for (const res of blocked) {
      expect(res.statusCode, res.body).toBe(403);
      // Mit Termin, Name der Veröffentlichung und wer geplant hat – und an wen man sich wenden kann
      expect(res.json().message).toContain('Veröffentlichung „Montag“, von Ada Admin');
      expect(res.json().message).toMatch(/für den \d{1,2}\. \S+ \d{4} um \d{2}:\d{2} \S+ geplant/);
      expect(res.json().message).toContain('frag Ada Admin');
    }
    // Ins Element einer anderen Seite verschieben/kopieren hinein geht ebenso wenig
    const foreignEl = await textEl(other.id, 'Woanders');
    expect((await api('POST', `/api/admin/elements/${foreignEl.id}/move`, { pageId: p.id, index: 0 }, u.token)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/pages/${p.id}/elements/copy`, { elementIds: [foreignEl.id] }, u.token)).statusCode).toBe(403);
    // Über die Schnittstelle für Extensions (z. B. KI-Assistent im Namen des Benutzers) ebenso
    expect(() => t.ctx.extensions.contentApi().elements.update(el.id, { headline: 'KI', body: doc('ki') }, { userId: u.id })).toThrow(/Veröffentlichung „Montag“/);
    // Der Editor zeigt das vorab: Termin und wer geplant hat
    const forPage = (await api('GET', `/api/admin/releases/for/page/${p.id}`, undefined, u.token)).json() as { name: string; publishAt: string | null; scheduledBy: string | null }[];
    expect(forPage).toEqual([expect.objectContaining({ name: 'Montag', scheduledBy: 'Ada Admin', publishAt: expect.any(String) })]);
    // Andere Seiten bearbeitet er weiter, und wer veröffentlichen darf, ändert auch die geplante Seite
    expect((await api('POST', `/api/admin/pages/${other.id}/elements`, { type: 'text', data: { headline: 'frei', body: doc('frei') } }, u.token)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { data: { headline: 'Vom Chef', body: doc('ok') } })).statusCode).toBe(200);

    await due(rel);
    const live = await pub('/page/kampagne');
    expect(live.statusCode).toBe(200);
    expect(live.body).toContain('Vom Chef');
    expect(live.body).not.toContain('UNREVIEWED EDITOR TEXT');
    // Nach dem Termin ist die Seite wieder frei
    expect((await api('PATCH', `/api/admin/elements/${el.id}`, { data: { headline: 'Später', body: doc('x') } }, u.token)).statusCode).toBe(200);
  });

  it('Datensätze in einer geplanten Veröffentlichung ändert nur, wer Datensätze veröffentlichen darf', async () => {
    t = await createTestApp();
    await newsType();
    const rec = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'Geplant' } })).json() as { id: number };
    const u = await user('r2@example.com', [await role('Schreiber2', ['pages.view', 'pages.edit', 'records.edit'])]);
    await scheduled([{ kind: 'record', id: rec.id }]);
    const res = await api('PATCH', `/api/admin/records/${rec.id}`, { data: { title: 'UNGEPRÜFT' } }, u.token);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().message).toContain('Dieser Datensatz ist für den');
    expect((await api('PATCH', `/api/admin/records/${rec.id}`, { data: { title: 'Geprüft' } })).statusCode).toBe(200);
  });

  it('Datensätze kommen nur mit dem Recht, sie zu veröffentlichen, in eine geplante Veröffentlichung (AUTH-6)', async () => {
    t = await createTestApp();
    await newsType();
    const u = await user('chef@example.com', [await role('Seitenchef', ['pages.view', 'pages.create', 'pages.edit', 'pages.publish', 'records.edit'])]);
    const rec = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'Geheim' } }, u.token)).json() as { id: number };
    expect((await api('POST', `/api/admin/records/${rec.id}/publish`, {}, u.token)).statusCode).toBe(403);
    const rel = await scheduled([{ kind: 'page', id: (await page('A')).id }]);
    const add = await api('POST', `/api/admin/releases/${rel}/items`, { kind: 'record', id: rec.id }, u.token);
    expect(add.statusCode, add.body).toBe(403);
    await due(rel);
    expect(((await api('GET', `/api/admin/records/${rec.id}`)).json() as { status: string }).status).toBe('draft');
  });

  it('fremde Veröffentlichungen und Einträge außerhalb des eigenen Bereichs bleiben unangetastet (AUTH-5)', async () => {
    t = await createTestApp();
    const a = await page('Bereich A');
    const b = await page('Bereich B');
    const rel = (await api('POST', '/api/admin/releases', { name: 'Admin-Release' })).json() as { id: number };
    await api('POST', `/api/admin/releases/${rel.id}/items`, { kind: 'page', id: b.id });
    await api('POST', `/api/admin/releases/${rel.id}/items`, { kind: 'page', id: a.id });
    const u = await user('a@example.com', [await role('Redaktion A', ['pages.view', 'pages.edit'], [a.id])]);
    const lea = await user('lea@example.com', [await role('Veröffentlichen in A', ['pages.view', 'pages.edit', 'pages.publish'], [a.id])]);

    expect((await api('POST', `/api/admin/releases/${rel.id}/items/remove`, { kind: 'page', id: b.id }, u.token)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/releases/${rel.id}/items/remove`, { kind: 'page', id: b.id }, lea.token)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/releases/${rel.id}/items/remove`, { kind: 'page', id: a.id }, u.token)).statusCode).toBe(403);
    expect((await api('PATCH', `/api/admin/releases/${rel.id}`, { name: 'Weg damit' }, u.token)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/releases/${rel.id}`, undefined, u.token)).statusCode).toBe(403);
    // Mit fremder Seite darin löscht sie auch niemand, der nur einen Bereich hat
    expect((await api('DELETE', `/api/admin/releases/${rel.id}`, undefined, lea.token)).statusCode).toBe(403);
    expect(((await api('GET', `/api/admin/releases/${rel.id}`)).json() as { items: unknown[] }).items).toHaveLength(2);

    // Die eigene Veröffentlichung verwaltet man weiter selbst
    const mine = (await api('POST', '/api/admin/releases', { name: 'Meins' }, u.token)).json() as { id: number };
    expect((await api('POST', `/api/admin/releases/${mine.id}/items`, { kind: 'page', id: a.id }, u.token)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/releases/${mine.id}`, { name: 'Meins, umbenannt' }, u.token)).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/releases/${mine.id}/items/remove`, { kind: 'page', id: a.id }, u.token)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/releases/${mine.id}`, undefined, u.token)).statusCode).toBe(200);
    // Wer veröffentlichen darf, räumt Einträge im eigenen Bereich auch aus fremden Veröffentlichungen
    expect((await api('POST', `/api/admin/releases/${rel.id}/items/remove`, { kind: 'page', id: a.id }, lea.token)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/releases/${rel.id}`)).statusCode).toBe(200);
  });
});

describe('Vorlagen und globale Blöcke über Seitenbereiche hinweg (AUTH-3, CONT-4)', () => {
  async function areas() {
    const a = await page('Bereich A');
    const b = await page('Bereich B');
    const editor = await user('a@example.com', [await role('Redaktion A', ['pages.view', 'pages.edit'], [a.id])]);
    return { a, b, editor };
  }

  it('Vorlagen von Personen mit anderem Bereich sind unsichtbar; Vorlagen ohne Bereich sind für alle geteilt', async () => {
    t = await createTestApp();
    const { a, b, editor } = await areas();
    const other = await user('b@example.com', [await role('Redaktion B', ['pages.view', 'pages.edit'], [b.id])]);
    await textEl(b.id, 'GEHEIMER ENTWURF B');
    const foreign = (await api('POST', '/api/admin/templates', { name: 'Vorlage aus B', pageId: b.id }, other.token)).json() as { id: number };
    // Wer auf alle Seiten zugreift, teilt seine Vorlagen mit allen – auch aus fremden Bereichen (wie vor 0.6.1)
    const shared = (await api('POST', '/api/admin/templates', { name: 'Admin-Vorlage', pageId: b.id })).json() as { id: number };
    // Ältere Vorlage ohne bekannte Herkunft, gespeichert vom Admin: ebenfalls geteilt
    t.ctx.db.prepare('UPDATE templates SET source_page_id = NULL, shared = NULL WHERE id = ?').run(shared.id);

    const list = (await api('GET', '/api/admin/templates', undefined, editor.token)).json() as { id: number }[];
    expect(list.map((x) => x.id)).toEqual([shared.id]);
    const ins = await api('POST', `/api/admin/pages/${a.id}/elements/from-template`, { templateId: foreign.id }, editor.token);
    expect(ins.statusCode).toBe(403);
    expect(ins.body).not.toContain('GEHEIMER ENTWURF B');
    expect((await api('PATCH', `/api/admin/templates/${foreign.id}`, { name: 'Umbenannt' }, editor.token)).statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/templates/${foreign.id}`, undefined, editor.token)).statusCode).toBe(403);
    // Die geteilte Vorlage fügt er ein – umbenennen oder löschen darf sie aber nur, wer sie angelegt hat
    expect((await api('POST', `/api/admin/pages/${a.id}/elements/from-template`, { templateId: shared.id }, editor.token)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/templates/${shared.id}`, undefined, editor.token)).statusCode).toBe(403);
    // Eigene Vorlagen verwaltet er selbst; die Person aus B sieht ihre eigene
    const own = (await api('POST', '/api/admin/templates', { name: 'Meine', pageId: a.id }, editor.token)).json() as { id: number };
    expect((await api('PATCH', `/api/admin/templates/${own.id}`, { name: 'Meine 2' }, editor.token)).statusCode).toBe(200);
    expect((await api('DELETE', `/api/admin/templates/${own.id}`, undefined, editor.token)).statusCode).toBe(200);
    expect(((await api('GET', '/api/admin/templates', undefined, other.token)).json() as { id: number }[]).map((x) => x.id).sort()).toEqual([foreign.id, shared.id].sort());
    expect((await api('DELETE', `/api/admin/templates/${foreign.id}`)).statusCode).toBe(200);
  });

  it('eine Bereichsvorlage wird nicht durch eine spätere Rollenänderung geteilt', async () => {
    t = await createTestApp();
    const { a, b, editor } = await areas();
    const other = await user('b@example.com', [await role('Redaktion B', ['pages.view', 'pages.edit'], [b.id])]);
    await textEl(a.id, 'GEHEIMER ENTWURF A', editor.token);
    const tpl = (await api('POST', '/api/admin/templates', { name: 'Aus A', pageId: a.id }, editor.token)).json() as { id: number };
    const sees = async () => ((await api('GET', '/api/admin/templates', undefined, other.token)).json() as { id: number }[]).some((x) => x.id === tpl.id);
    expect(await sees()).toBe(false);
    // Alle Rollen weg (ohne Seitenbereich, aber auch ohne Seitenrechte) – oder nur noch Datensatz-Rechte
    expect((await api('PATCH', `/api/admin/users/${editor.id}`, { roleIds: [] })).statusCode).toBe(200);
    expect(await sees()).toBe(false);
    const ins = await api('POST', `/api/admin/pages/${b.id}/elements/from-template`, { templateId: tpl.id }, other.token);
    expect(ins.statusCode).toBe(403);
    expect(ins.body).not.toContain('GEHEIMER ENTWURF A');
    await api('PATCH', `/api/admin/users/${editor.id}`, { roleIds: [await role('Nur News', ['records.edit'])] });
    expect(await sees()).toBe(false);
    // Sogar zum Admin befördert: gespeichert wurde sie im Bereich, also bleibt sie dort
    const adminRole = ((await api('GET', '/api/admin/roles')).json() as { id: number; isSystem: boolean }[]).find((r) => r.isSystem)!.id;
    await api('PATCH', `/api/admin/users/${editor.id}`, { roleIds: [adminRole] });
    expect(await sees()).toBe(false);

    // Vorlagen von vor 0.6.1 (ohne Vermerk): geteilt nur, solange die Person heute aktiv ist, keinen Bereich hat und Seitenrechte
    t.ctx.db.prepare('UPDATE templates SET shared = NULL, source_page_id = NULL WHERE id = ?').run(tpl.id);
    expect(await sees()).toBe(true);
    await api('PATCH', `/api/admin/users/${editor.id}`, { roleIds: [] });
    expect(await sees()).toBe(false);
  });

  it('eine geteilte Vorlage bringt keinen Block mit, dessen Inhalt der Benutzer nicht sehen darf', async () => {
    t = await createTestApp();
    const { a, b, editor } = await areas();
    const el = await textEl(b.id, 'GEHEIMER BLOCK B');
    await api('POST', '/api/admin/blocks', { name: 'Block B', elementId: el.id });
    // Admin speichert eine Vorlage aus A, deren Element auf den Block zeigt (Inhalt der Vorlage: harmlos)
    const own = await textEl(a.id, 'harmlos');
    t.ctx.db.prepare("UPDATE content_elements SET settings = json_set(settings, '$.blockId', 1) WHERE id = ?").run(own.id);
    const tpl = (await api('POST', '/api/admin/templates', { name: 'Mit Block', pageId: a.id, elementIds: [own.id] })).json() as { id: number };
    await api('DELETE', `/api/admin/elements/${own.id}`);
    const ins = await api('POST', `/api/admin/pages/${a.id}/elements/from-template`, { templateId: tpl.id }, editor.token);
    expect(ins.statusCode, ins.body).toBe(200);
    expect(ins.body).not.toContain('GEHEIMER BLOCK B');
  });

  it('zeigt den Inhalt eines Blocks nur, wenn er im Bereich steht, öffentlich ist oder nirgends verwendet wird', async () => {
    t = await createTestApp();
    const { a, b, editor } = await areas();
    const el = await textEl(b.id, 'GEHEIMER ENTWURF B');
    const blk = (await api('POST', '/api/admin/blocks', { name: 'Block B', elementId: el.id })).json() as { id: number };

    const seen = (await api('GET', '/api/admin/blocks', undefined, editor.token)).json() as { id: number; data: object; locked?: boolean }[];
    expect(JSON.stringify(seen)).not.toContain('GEHEIMER ENTWURF B');
    expect(seen.find((x) => x.id === blk.id)).toMatchObject({ data: {}, translations: {}, locked: true });
    const ins = await api('POST', `/api/admin/pages/${a.id}/elements/from-block`, { blockId: blk.id }, editor.token);
    expect(ins.statusCode).toBe(403);
    expect(ins.body).not.toContain('GEHEIMER ENTWURF B');

    // Geht die Seite online, ist der Inhalt ohnehin öffentlich – dann lässt sich der Block überall verwenden
    expect((await api('POST', `/api/admin/pages/${b.id}/publish`, {})).statusCode).toBe(200);
    const after = (await api('GET', '/api/admin/blocks', undefined, editor.token)).json() as { id: number; locked?: boolean }[];
    expect(after.find((x) => x.id === blk.id)?.locked).toBeFalsy();
    expect(JSON.stringify(after)).toContain('GEHEIMER ENTWURF B');
    expect((await api('POST', `/api/admin/pages/${a.id}/elements/from-block`, { blockId: blk.id }, editor.token)).statusCode).toBe(200);
  });

  it('wer auf einen Bereich beschränkt ist, ändert keinen Block, der noch live auf fremden Seiten steht (CONT-4)', async () => {
    t = await createTestApp();
    const mine = await page('Mein Bereich');
    const foreign = await page('Fremd');
    const blk = (await api('POST', '/api/admin/blocks', { name: 'Kontakt', type: 'text' })).json() as { id: number };
    expect((await api('PATCH', `/api/admin/blocks/${blk.id}`, { data: { headline: 'Original', body: doc('Original') } })).statusCode).toBe(200);
    const el = (await api('POST', `/api/admin/pages/${foreign.id}/elements/from-block`, { blockId: blk.id })).json() as { id: number };
    expect((await api('PATCH', `/api/admin/pages/${foreign.id}`, { status: 'published' })).statusCode).toBe(200);
    // Im Arbeitsstand entfernt, aber noch nicht veröffentlicht: live steht der Block weiter dort
    expect((await api('DELETE', `/api/admin/elements/${el.id}`)).statusCode).toBe(200);
    const u = await user('b@example.com', [await role('Bereich', ['pages.view', 'pages.edit', 'pages.publish'], [mine.id])]);

    const res = await api('PATCH', `/api/admin/blocks/${blk.id}`, { data: { headline: 'DEFACED BY MOUNT USER', body: doc('x') } }, u.token);
    expect(res.statusCode).toBe(403);
    expect((await api('DELETE', `/api/admin/blocks/${blk.id}`, undefined, u.token)).statusCode).toBe(403);
    const live = await pub('/page/fremd');
    expect(live.body).toContain('Original');
    expect(live.body).not.toContain('DEFACED BY MOUNT USER');
    // Die Verwendung zählt die Live-Seite mit (für Benutzer mit Seitenbereich, deren Rechte davon abhängen)
    const listed = (await api('GET', '/api/admin/blocks', undefined, u.token)).json() as { id: number; usage: number }[];
    expect(listed.find((x) => x.id === blk.id)?.usage).toBe(1);
    // … und für alle anderen auch – sonst hieße es vor dem Löschen „steht noch auf keiner Seite“
    const forAdmin = (await api('GET', '/api/admin/blocks')).json() as { id: number; usage: number }[];
    expect(forAdmin.find((x) => x.id === blk.id)?.usage).toBe(1);
  });
});

describe('Veröffentlichte Datensätze nimmt nur offline, wer veröffentlichen darf (CONT-5)', () => {
  it('Löschen und endgültiges Löschen veröffentlichter Datensätze braucht records.publish', async () => {
    t = await createTestApp();
    const ct = await api('POST', '/api/admin/content-types', { key: 'news', name: 'News', kind: 'record', fields: [{ key: 'title', label: 'Titel', type: 'text' }] });
    expect(ct.statusCode, ct.body).toBe(200);
    const live = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'Live-News' } })).json() as { id: number };
    expect((await api('POST', `/api/admin/records/${live.id}/publish`, {})).statusCode).toBe(200);
    const u = await user('r2@example.com', [await role('Schreiber2', ['pages.view', 'pages.edit', 'records.edit'])]);

    expect((await api('POST', `/api/admin/records/${live.id}/unpublish`, {}, u.token)).statusCode).toBe(403);
    const del = await api('DELETE', `/api/admin/records/${live.id}`, undefined, u.token);
    expect(del.statusCode, del.body).toBe(403);
    expect((await pub(`/api/delivery/records/news/${live.id}`)).statusCode).toBe(200);

    // Entwürfe löscht er weiter selbst
    const draft = (await api('POST', '/api/admin/records', { type: 'news', data: { title: 'Entwurf' } }, u.token)).json() as { id: number };
    expect((await api('DELETE', `/api/admin/records/${draft.id}`, undefined, u.token)).statusCode).toBe(200);

    // Im Papierkorb: einen veröffentlichten Datensatz endgültig löschen nur mit Recht zum Veröffentlichen
    expect((await api('DELETE', `/api/admin/records/${live.id}`)).statusCode).toBe(200);
    const entries = ((await api('GET', '/api/admin/trash', undefined, u.token)).json() as { entries: { id: number; title: string; canPurge: boolean }[] }).entries;
    const liveEntry = entries.find((e) => e.title === 'Live-News')!;
    expect(liveEntry.canPurge).toBe(false);
    expect(entries.find((e) => e.title === 'Entwurf')!.canPurge).toBe(true);
    expect((await api('DELETE', `/api/admin/trash/${liveEntry.id}`, undefined, u.token)).statusCode).toBe(403);
    expect((await api('DELETE', '/api/admin/trash', undefined, u.token)).json()).toEqual({ deleted: 1 });
    expect(((await api('GET', '/api/admin/trash')).json() as { entries: { title: string }[] }).entries.map((e) => e.title)).toEqual(['Live-News']);
  });
});

describe('Import (CONT-7)', () => {
  it('übernimmt keine Verknüpfung mit globalen Blöcken einer anderen Website', async () => {
    t = await createTestApp();
    const blk = (await api('POST', '/api/admin/blocks', { name: 'Intern', type: 'text' })).json() as { id: number };
    await api('PATCH', `/api/admin/blocks/${blk.id}`, { data: { headline: 'LOCAL BLOCK CONTENT', body: doc('x') } });
    const bundle = {
      format: 'elysium-export', version: 1, exportedAt: new Date().toISOString(),
      pages: [{ id: 1, parentId: null, sorting: 0, title: 'Import', slug: 'import', kind: 'page', status: 'published', hiddenInNav: false, isHome: false, meta: {},
        elements: [{ id: 9, type: 'text', sorting: 0, data: { headline: 'Imported headline', body: doc('imported') }, settings: { blockId: blk.id, anchor: 'oben' } }] }],
    };
    importContent(t.ctx, bundle, { mode: 'merge', parentId: null, userId: 1, keepStatus: true });
    const res = await pub('/page/import');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Imported headline');
    expect(res.body).not.toContain('LOCAL BLOCK CONTENT');
  });
});

describe('Papierkorb nach dem Wiederherstellen einer Version (CONT-8)', () => {
  it('stellt eine Seite wieder her, auch wenn eines ihrer Elemente inzwischen auf einer anderen Seite zurück ist', async () => {
    t = await createTestApp();
    await languages();
    const a = await page('A');
    const b = await page('B');
    const el = await textEl(a.id, 'Wandert');
    await api('POST', `/api/admin/pages/${a.id}/publish`, {});
    const version = ((await api('GET', `/api/admin/pages/${a.id}/versions`)).json() as { id: number }[])[0]!.id;
    await api('POST', `/api/admin/elements/${el.id}/move`, { pageId: b.id, index: 0 });
    expect((await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'Wanders', body: doc('en') } })).statusCode).toBe(200);
    await api('DELETE', `/api/admin/pages/${b.id}`);
    // Die Version von A bringt das Element mit seiner alten ID zurück
    expect((await api('POST', `/api/admin/versions/${version}/restore`, {})).statusCode).toBe(200);
    expect(t.ctx.elements.forPage(a.id).map((e) => e.id)).toEqual([el.id]);

    const res = await api('POST', `/api/admin/trash/${(await trashEntry('B')).id}/restore`, {});
    expect(res.statusCode, res.body).toBe(200);
    const onB = t.ctx.elements.forPage(b.id);
    expect(onB).toHaveLength(1);
    expect(onB[0]!.id).not.toBe(el.id);
    expect(onB[0]!.data).toMatchObject({ headline: 'Wandert' });
    // Die Übersetzung gehört zum neuen Element von B, die von A bleibt unberührt
    expect(t.ctx.translations.elementsFor('en', [onB[0]!.id]).get(onB[0]!.id)).toMatchObject({ headline: 'Wanders' });
    expect(t.ctx.elements.forPage(a.id).map((e) => e.id)).toEqual([el.id]);
  });
});

describe('Element verschieben (CONT-9)', () => {
  it('markiert auch die Seite als geändert, von der das Element kommt', async () => {
    t = await createTestApp();
    const a = await page('A');
    const b = await page('B');
    const el = await textEl(a.id, 'wandert');
    await api('POST', `/api/admin/pages/${a.id}/publish`, {});
    await api('POST', `/api/admin/pages/${b.id}/publish`, {});
    await api('POST', `/api/admin/elements/${el.id}/move`, { pageId: b.id, index: 0 });
    expect(t.ctx.pages.get(a.id)!.contentChanged).toBe(true);
    expect(t.ctx.pages.get(b.id)!.contentChanged).toBe(true);
    const pending = (await api('GET', '/api/admin/pages/publish-all')).json() as { pages: { id: number }[] };
    expect(pending.pages.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
  });
});

describe('Pfade in anderen Sprachen (CONT-10)', () => {
  it('lehnt eine Adresse ab, deren Pfad in einer Übersetzung schon belegt ist', async () => {
    t = await createTestApp();
    await languages();
    const a = await page('Produkte');
    const b = await page('Waren');
    await api('PATCH', `/api/admin/pages/${a.id}`, { status: 'published' });
    await api('PATCH', `/api/admin/pages/${b.id}`, { status: 'published' });
    expect((await api('PUT', `/api/admin/pages/${a.id}/translations/en`, { title: 'Products', slug: 'products', status: 'published', meta: {} })).statusCode).toBe(200);
    const res = await api('PATCH', `/api/admin/pages/${b.id}`, { slug: 'products' });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().message).toContain('/en/products');
    expect(t.ctx.pages.get(b.id)!.slug).toBe('waren');
    // Verschieben unter eine andere Seite prüft ebenso
    const c = await page('Products', null);
    expect(c.slug).not.toBe('products');
  });
});

describe('Alle veröffentlichen mit Übersetzungen (CONT-11)', () => {
  it('macht bei einem Pfadkonflikt mit den übrigen Übersetzungen weiter und meldet ihn', async () => {
    t = await createTestApp();
    await languages();
    const a = await page('A');
    const b = await page('B');
    const c = await page('C');
    expect((await api('PUT', `/api/admin/pages/${c.id}/translations/en`, { title: 'C en', slug: 'c-en', status: 'draft', meta: {} })).statusCode).toBe(200);
    // Bestand aus älteren Ständen: zwei Entwürfe mit demselben Pfad
    const insert = t.ctx.db.prepare("INSERT INTO page_translations (page_id, lang, title, slug, meta, status, updated_at) VALUES (?, 'en', ?, 'same', '{}', 'draft', ?)");
    insert.run(a.id, 'A en', new Date().toISOString());
    insert.run(b.id, 'B en', new Date().toISOString());

    const res = await api('POST', '/api/admin/pages/publish-all', { translations: true });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { published: number; translations: number; failed: { title: string; message: string }[] };
    expect(body.published).toBe(3);
    expect(body.translations).toBe(1);
    expect(body.failed.map((f) => f.title).sort()).toEqual(['A en', 'B en']);
    expect(t.ctx.translations.page(c.id, 'en')!.status).toBe('published');
  });
});

describe('Seite duplizieren (CONT-12)', () => {
  it('nimmt Übersetzungen mit – die der Seite als Entwurf mit freier Adresse', async () => {
    t = await createTestApp();
    await languages();
    const a = await page('A');
    const el = await textEl(a.id, 'de');
    expect((await api('PUT', `/api/admin/elements/${el.id}/translations/en`, { data: { headline: 'en', body: doc('en') } })).statusCode).toBe(200);
    expect((await api('PUT', `/api/admin/pages/${a.id}/translations/en`, { title: 'A en', slug: 'a-en', status: 'published', meta: { seoTitle: 'SEO en' } })).statusCode).toBe(200);

    const res = await api('POST', `/api/admin/pages/${a.id}/duplicate`, {});
    expect(res.statusCode, res.body).toBe(200);
    const copy = res.json() as { id: number };
    const tr = (await api('GET', `/api/admin/pages/${copy.id}/translations/en`)).json() as { translation: { title: string; slug: string; status: string; meta: { seoTitle?: string } }; elements: Record<string, { headline: string }> };
    expect(tr.translation).toMatchObject({ status: 'draft', meta: { seoTitle: 'SEO en' } });
    expect(tr.translation.slug).not.toBe('a-en');
    expect(Object.values(tr.elements).map((e) => e.headline)).toEqual(['en']);
    // Das Original bleibt, wie es war
    expect(t.ctx.translations.page(a.id, 'en')).toMatchObject({ slug: 'a-en', status: 'published' });
  });
});

describe('Zwischenspeicher der Live-Versionen (CONT-13)', () => {
  it('verdrängt bei voller Grenze nur den am längsten unbenutzten Eintrag statt alles zu leeren', async () => {
    t = await createTestApp();
    const versions = t.ctx.versions;
    versions.cacheLimit = 5;
    const ids: number[] = [];
    for (let i = 0; i < 8; i++) {
      const p = await page(`Seite ${i}`);
      await textEl(p.id, `Inhalt ${i}`);
      await api('POST', `/api/admin/pages/${p.id}/publish`, {});
      ids.push(p.id);
    }
    const live = (id: number) => versions.live(t.ctx.pages.get(id)!)!;
    for (const id of ids.slice(0, 5)) live(id);
    expect(versions.cacheSize).toBe(5);
    live(ids[0]!); // zuletzt benutzt → bleibt
    live(ids[5]!); // verdrängt ids[1]
    live(ids[6]!); // verdrängt ids[2]
    expect(versions.cacheSize).toBe(5);
    expect(versions.cachedPages().sort()).toEqual([ids[0], ids[3], ids[4], ids[5], ids[6]].sort());
    expect(live(ids[2]!).elements[0]!.data).toMatchObject({ headline: 'Inhalt 2' });
  });
});

describe('Belegte übersetzte Adressen beim Zurückholen und Importieren (Nachprüfung zu CONT-10)', () => {
  it('Papierkorb: die zurückgeholte Übersetzung bekommt eine freie Adresse und wird Entwurf', async () => {
    t = await createTestApp();
    await languages();
    const a = await page('Alpha');
    await api('PATCH', `/api/admin/pages/${a.id}`, { status: 'published' });
    expect((await api('PUT', `/api/admin/pages/${a.id}/translations/en`, { title: 'Products', slug: 'products', status: 'published', meta: {} })).statusCode).toBe(200);
    await api('DELETE', `/api/admin/pages/${a.id}`);
    const b = await page('Beta');
    expect((await api('PUT', `/api/admin/pages/${b.id}/translations/en`, { title: 'Products', slug: 'products', status: 'draft', meta: {} })).statusCode).toBe(200);

    const res = await api('POST', `/api/admin/trash/${(await trashEntry('Alpha')).id}/restore`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().translations).toEqual([{ pageId: a.id, lang: 'en', slug: 'products-2' }]);
    expect(t.ctx.translations.page(a.id, 'en')).toMatchObject({ slug: 'products-2', status: 'draft' });
    // Die Seite, die die Adresse inzwischen hat, behält sie
    expect(t.ctx.translations.page(b.id, 'en')).toMatchObject({ slug: 'products' });
  });

  it('Papierkorb: reicht eine neue Adresse der Seite selbst, bleibt eine veröffentlichte Übersetzung unangetastet', async () => {
    t = await createTestApp();
    await languages();
    const r = await page('Products');
    const c = await page('Items', r.id);
    await api('PATCH', `/api/admin/pages/${c.id}`, { status: 'published' });
    expect((await api('PUT', `/api/admin/pages/${c.id}/translations/en`, { title: 'Items', slug: 'items', status: 'published', meta: {} })).statusCode).toBe(200);
    await api('DELETE', `/api/admin/pages/${r.id}`);
    // Eine andere Seite belegt inzwischen /en/products (und darunter /en/products/items)
    const e = await page('Waren');
    await api('PUT', `/api/admin/pages/${e.id}/translations/en`, { title: 'Products', slug: 'products', status: 'draft', meta: {} });
    await page('Items', e.id);

    const res = await api('POST', `/api/admin/trash/${(await trashEntry('Products')).id}/restore`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ renamed: true, translations: [] });
    expect(t.ctx.pages.get(r.id)!.slug).toBe('products-2');
    expect(t.ctx.translations.page(c.id, 'en')).toMatchObject({ slug: 'items', status: 'published' });
  });

  it('Import: der eigene Export lässt sich hinzufügen, belegte übersetzte Adressen weichen aus', async () => {
    t = await createTestApp();
    await languages();
    const a = await page('Alpha');
    const child = await page('Kind', a.id);
    await api('PUT', `/api/admin/pages/${a.id}/translations/en`, { title: 'Products', slug: 'products', status: 'draft', meta: {} });
    await api('PUT', `/api/admin/pages/${child.id}/translations/en`, { title: 'Child', slug: 'child', status: 'draft', meta: {} });
    const bundle = exportContent(t.ctx, { withFiles: false });
    const result = importContent(t.ctx, bundle as never, { mode: 'merge', parentId: null, userId: 1, keepStatus: false });
    expect(result.pages).toBe(2);
    expect(result.translationsMoved).toBe(1);
    const imported = t.ctx.pages.all().find((p) => p.title === 'Alpha' && p.id !== a.id)!;
    expect(t.ctx.translations.page(imported.id, 'en')).toMatchObject({ slug: 'products-2', status: 'draft' });
    expect(t.ctx.translations.page(a.id, 'en')).toMatchObject({ slug: 'products' });
  });
});

describe('Duplizieren weicht belegten Adressen aus (Nachprüfung zu CONT-12)', () => {
  it('nimmt eine freie Adresse, wenn „…-kopie“ in einer Übersetzung schon belegt ist', async () => {
    t = await createTestApp();
    await languages();
    const a = await page('A');
    const b = await page('B');
    expect((await api('PUT', `/api/admin/pages/${b.id}/translations/en`, { title: 'B en', slug: 'a-kopie', status: 'draft', meta: {} })).statusCode).toBe(200);
    const res = await api('POST', `/api/admin/pages/${a.id}/duplicate`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { slug: string }).slug).toBe('a-kopie-2');
  });
});
