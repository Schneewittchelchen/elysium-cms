import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { EXPORT_FORMAT, importContent } from '../src/content/transfer';
import { MAX_UPLOAD_BYTES } from '../src/content/media';
import { HttpError } from '../src/lib/errors';

/**
 * Nachgestellte Wege aus der Sicherheitsprüfung vor 0.9 – jeder Test beschreibt, was vorher ging, und prüft, dass es
 * jetzt abgewiesen wird.
 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const api = (method: string, url: string, payload?: unknown, cookie = t.token) => t.req({ method: method as 'GET', url, payload: payload as object, cookie });

async function page(title: string, parentId: number | null = null, extra: Record<string, unknown> = {}) {
  const res = await api('POST', '/api/admin/pages', { title, parentId, ...extra });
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
const publish = async (id: number) => expect((await api('PATCH', `/api/admin/pages/${id}`, { status: 'published' })).statusCode).toBe(200);

describe('Adressen ändern ohne Veröffentlichungsrecht', () => {
  it('die Adresse eines Ordners (Teil der Adressen veröffentlichter Seiten) ändert nur, wer veröffentlichen darf', async () => {
    t = await createTestApp();
    const folder = await page('Produkte', null, { kind: 'folder' });
    const child = await page('Kamera', folder.id);
    await publish(child.id);
    const draft = await page('Entwurf');
    const draftChild = await page('Unterseite', draft.id);
    await publish(draftChild.id);
    const plain = await page('Nur Entwurf');
    const editor = await user('ed@example.com', [await role('Schreibende', ['pages.view', 'pages.edit'])]);

    const folderRes = await api('PATCH', `/api/admin/pages/${folder.id}`, { slug: 'gekapert' }, editor.token);
    expect(folderRes.statusCode, folderRes.body).toBe(403);
    // Ein Entwurf mit veröffentlichter Unterseite: seine Adresse steckt in deren Adresse
    expect((await api('PATCH', `/api/admin/pages/${draft.id}`, { slug: 'anders' }, editor.token)).statusCode).toBe(403);
    expect((await api('GET', '/page/produkte/kamera')).statusCode).toBe(200);
    // Ein reiner Entwurf ohne öffentliche Unterseiten bleibt frei änderbar, der Titel des Ordners ebenso
    expect((await api('PATCH', `/api/admin/pages/${plain.id}`, { slug: 'neu' }, editor.token)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/pages/${folder.id}`, { title: 'Alle Produkte' }, editor.token)).statusCode).toBe(200);
    // Mit Veröffentlichungsrecht geht es
    expect((await api('PATCH', `/api/admin/pages/${folder.id}`, { slug: 'sortiment' })).statusCode).toBe(200);
  });
});

describe('Weiterleitungen mit Seitenbereich', () => {
  it('wer auf Seitenbereiche beschränkt ist, legt keine Weiterleitung auf fremde Adressen an', async () => {
    t = await createTestApp();
    const area = await page('Bereich');
    const scoped = await user('sc@example.com', [await role('Bereich-Redaktion', ['pages.view', 'redirects.manage'], [area.id])]);
    // Seite im eigenen Bereich als Tarnung, dazu eine fremde Adresse: die fremde Adresse hätte gewonnen
    const both = await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toPageId: area.id, toUrl: 'https://boese.example.com/' }, scoped.token);
    expect(both.statusCode, both.body).toBe(403);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toUrl: 'https://boese.example.com/' }, scoped.token)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toUrl: '/bereich' }, scoped.token)).statusCode).toBe(403);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/aktion', toPageId: area.id }, scoped.token)).statusCode).toBe(200);
    // Auch ohne Seitenbereich: Seite und Adresse zugleich sind kein eindeutiges Ziel
    const ambiguous = await api('POST', '/api/admin/redirects', { fromPath: '/zwei', toPageId: area.id, toUrl: 'https://example.com/' });
    expect(ambiguous.statusCode).toBe(400);
    expect((await api('POST', '/api/admin/redirects', { fromPath: '/zwei', toUrl: 'https://example.com/' })).statusCode).toBe(200);
    // Alte Zeilen mit fremder Adresse (vor dieser Prüfung angelegt) sieht die beschränkte Person nicht
    t.ctx.db.prepare("UPDATE redirects SET to_url = 'https://boese.example.com/' WHERE from_path = '/aktion'").run();
    const list = (await api('GET', '/api/admin/redirects', undefined, scoped.token)).json() as { fromPath: string }[];
    expect(list.map((r) => r.fromPath)).toEqual([]);
  });
});

describe('Besucherstatistik', () => {
  it('nimmt keine spitzen Klammern in Ereignissen und Kampagnen an (Schutz für die Anzeige)', async () => {
    t = await createTestApp();
    const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    expect(t.ctx.visits.event({ name: '<img src=x onerror=alert(1)>', ip: '10.0.0.1', userAgent: CHROME })).toBe(false);
    expect(t.ctx.visits.event({ name: 'Formular > Kontakt', ip: '10.0.0.1', userAgent: CHROME })).toBe(false);
    expect(t.ctx.visits.event({ name: 'Formular abgeschickt', ip: '10.0.0.1', userAgent: CHROME })).toBe(true);
    // Über die öffentliche Schnittstelle: Der Aufruf zählt, die Kampagne mit Klammern nicht
    const visit = (payload: object, remoteAddress: string) => t.app.inject({ method: 'POST', url: '/api/delivery/visit', headers: { 'user-agent': CHROME }, remoteAddress, payload });
    expect((await visit({ p: '/', c: '<b>Sommer</b>', r: '<script>' }, '10.0.0.2')).statusCode).toBe(204);
    await visit({ e: '<i>Klick</i>' }, '10.0.0.2');
    await visit({ p: '/', c: 'Herbst' }, '10.0.0.3');
    const s = t.ctx.visits.summary('7d');
    expect(s.totals.views).toBe(2);
    expect(s.campaigns).toEqual([{ value: 'Herbst', count: 1 }]);
    expect(s.events).toEqual([{ value: 'Formular abgeschickt', count: 1 }]);
    expect(JSON.stringify(s)).not.toMatch(/[<>]/);
  });
});

describe('Dateinamen in der Mediathek', () => {
  it('entfernt Steuerzeichen für die Schreibrichtung (eine „.exe“ sähe sonst aus wie ein Bild)', async () => {
    t = await createTestApp();
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#369' } }).png().toBuffer();
    const boundary = '----elysium';
    const name = 'bild\u202Egnp.exe\u2066\u200F.png';
    const up = await t.req({
      method: 'POST',
      url: '/api/admin/media',
      cookie: t.token,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    });
    expect(up.statusCode, up.body).toBe(200);
    const media = up.json() as { id: number; originalName: string };
    expect(media.originalName).toBe('bildgnp.exe.png');

    const renamed = await api('PATCH', `/api/admin/media/${media.id}`, { originalName: 'foto\u202A\u202B\u202C\u202D\u200E\u2067\u2068\u2069.jpg' });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect((renamed.json() as { originalName: string }).originalName).toBe('foto.jpg');
    // Besteht der Name nur aus solchen Zeichen, bleibt nichts übrig – das ist kein Name
    expect((await api('PATCH', `/api/admin/media/${media.id}`, { originalName: '\u202E\u202E' })).statusCode).toBe(422);
  });
});

describe('Import', () => {
  it('weist eine Datei im Import ab, die gr\u00F6\u00DFer ist als ein Upload sein darf \u2013 bevor sie entschl\u00FCsselt wird', async () => {
    t = await createTestApp();
    const bundle = (file: string) => ({
      format: EXPORT_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      media: [{ id: 1, originalName: 'riesig.png', mime: 'image/png', file }],
      pages: [],
    });
    // Ein Zeichen mehr, als die Base64-Form einer Datei mit der Upload-Grenze braucht
    const tooLong = 'A'.repeat(Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 4);
    const decode = vi.spyOn(Buffer, 'from');
    let error: unknown;
    try {
      importContent(t.ctx, bundle(tooLong), { mode: 'merge', userId: 1 });
    } catch (err) {
      error = err;
    }
    const decoded = decode.mock.calls.some((args) => (args as unknown[])[1] === 'base64');
    decode.mockRestore();
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(400);
    expect(JSON.stringify((error as HttpError).details)).toContain('media.0.file');
    expect(decoded).toBe(false);
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS n FROM media').get() as { n: number }).n).toBe(0);
  });
});

describe('Sicherheits-Kopfzeilen', () => {
  it('schickt Permissions-Policy mit jeder Antwort der Schnittstellen und der Auslieferung – auch mit der 400 für eine kaputte Adresse', async () => {
    t = await createTestApp();
    for (const url of ['/api/meta', '/api/admin/pages', '/page', '/api/delivery/pages']) {
      const res = await t.app.inject({ method: 'GET', url, headers: { cookie: t.token } });
      expect(res.headers['permissions-policy'], url).toMatch(/camera=\(\)/);
    }
    const bad = await t.app.inject({ method: 'GET', url: '/%' });
    expect(bad.statusCode).toBe(400);
    expect(bad.headers['permissions-policy']).toMatch(/camera=\(\)/);
    expect(bad.headers['x-content-type-options']).toBe('nosniff');
    expect(bad.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(bad.headers['x-frame-options']).toBeDefined();
    expect(bad.headers['referrer-policy']).toBeDefined();
    expect(bad.json()).toMatchObject({ error: 'BAD_REQUEST' });
    // Den angefragten Pfad wiederholt die Antwort nicht
    expect(bad.body).not.toContain('%');
  });

  it('nicht auf den Seiten des Backends: Die Vorschau im visuellen Editor ist das eigene Frontend und darf Kamera, Standort und Bezahlen nutzen', async () => {
    t = await createTestApp();
    // Ein Permissions-Policy der einbettenden Seite gälte auch für das Frontend im iframe
    for (const url of ['/admin', '/admin/', '/admin/pages/1/visual', '/admin/install']) {
      const res = await t.app.inject({ method: 'GET', url, headers: { cookie: t.token } });
      expect(res.headers['permissions-policy'], url).toBeUndefined();
    }
  });
});
