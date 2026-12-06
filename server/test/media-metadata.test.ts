import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './helpers';
import { ImageTooComplexError, stripLocation } from '../src/lib/exif';

/** Hochgeladene Bilder: Standort entfernen (alle Formate), Ausrichtung beachten. */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

async function upload(name: string, buf: Buffer) {
  const boundary = '----elysium';
  const res = await t.req({
    method: 'POST',
    url: '/api/admin/media',
    cookie: t.token,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), buf, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number; filename: string; width: number; height: number };
}
const stored = (filename: string) => fs.readFileSync(path.join(t.ctx.config.uploadsDir, filename));

// Die Sekunden der Koordinaten (4242/100) als Bytes, in beiden Byte-Reihenfolgen
const le = Buffer.alloc(8);
le.writeUInt32LE(4242, 0);
le.writeUInt32LE(100, 4);
const be = Buffer.alloc(8);
be.writeUInt32BE(4242, 0);
be.writeUInt32BE(100, 4);
const hasCoordinates = (b: Buffer) => b.includes(le) || b.includes(be);
const EXIF = { IFD0: { Make: 'Testkamera' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 13/1 4242/100', GPSLongitudeRef: 'E', GPSLongitude: '6/1 46/1 4343/100' } };
const XMP =
  '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" ' +
  'exif:GPSLatitude="51,13.707N" exif:GPSLongitude="6,46.7238E" photoshop:City="Musterstadt"><exif:GPSAltitude>123/1</exif:GPSAltitude>' +
  '<dc:creator><rdf:Seq><rdf:li>Fotografin Muster</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
const base = (fmt: 'jpeg' | 'png' | 'webp' | 'avif') => sharp({ create: { width: 40, height: 20, channels: 3, background: '#a33' } })[fmt]();

describe('Standort in Fotos', () => {
  it('WebP, PNG und AVIF werden ohne GPS gespeichert – Kamera-Angaben, Ausrichtung und Bild bleiben', async () => {
    t = await createTestApp();
    for (const fmt of ['webp', 'png', 'avif'] as const) {
      const photo = await base(fmt).withExif(EXIF).toBuffer();
      expect(hasCoordinates(photo), fmt).toBe(true);
      const file = await upload(`foto.${fmt}`, photo);
      const out = stored(file.filename);
      expect(hasCoordinates(out), fmt).toBe(false);
      // nicht neu kodiert: gleiche Größe, Kamera-Angabe noch da, Bild lässt sich lesen
      expect(out.length, fmt).toBe(photo.length);
      expect(out.includes(Buffer.from('Testkamera')), fmt).toBe(true);
      const meta = await sharp(out).metadata();
      expect([meta.width, meta.height], fmt).toEqual([40, 20]);
      // auch über die öffentliche Adresse
      expect(hasCoordinates((await t.app.inject({ method: 'GET', url: `/uploads/${file.filename}` })).rawPayload), fmt).toBe(false);
    }
  });

  it('Standort im XMP (JPEG, PNG, WebP, AVIF) wird entfernt, andere XMP-Angaben bleiben', async () => {
    t = await createTestApp();
    for (const fmt of ['jpeg', 'png', 'webp', 'avif'] as const) {
      const photo = await base(fmt).withXmp(XMP).toBuffer();
      const file = await upload(`xmp.${fmt}`, photo);
      const xmp = (await sharp(stored(file.filename)).metadata()).xmp?.toString('utf8') ?? '';
      expect(xmp, fmt).toContain('Fotografin Muster');
      expect(xmp, fmt).not.toMatch(/GPS|51,13|Musterstadt|123\/1/);
    }
  });

  it('Animierte WebP bleiben animiert, die JPEG-Ausrichtung bleibt erhalten', async () => {
    t = await createTestApp();
    const frame = (c: string) => sharp({ create: { width: 20, height: 20, channels: 3, background: c } }).png().toBuffer();
    const anim = await sharp([await frame('#f00'), await frame('#00f')], { join: { animated: true } }).webp().withExif(EXIF).toBuffer();
    const file = await upload('anim.webp', anim);
    expect(hasCoordinates(stored(file.filename))).toBe(false);
    expect((await sharp(stored(file.filename), { animated: true }).metadata()).pages).toBe(2);

    const turned = await base('jpeg').withExif(EXIF).withMetadata({ orientation: 6 }).toBuffer();
    const jpg = await upload('hoch.jpg', turned);
    expect(hasCoordinates(stored(jpg.filename))).toBe(false);
    expect((await sharp(stored(jpg.filename)).metadata()).orientation).toBe(6);
  });
});

describe('Ausrichtung (EXIF)', () => {
  /** Querformat 400 × 200: links rot, rechts blau – mit Ausrichtung 6 angezeigt als 200 × 400, oben rot, unten blau */
  async function turnedPhoto(orientation: number) {
    const square = (c: string) => sharp({ create: { width: 200, height: 200, channels: 3, background: c } }).png().toBuffer();
    return sharp({ create: { width: 400, height: 200, channels: 3, background: '#000' } })
      .composite([
        { input: await square('#ff0000'), left: 0, top: 0 },
        { input: await square('#0000ff'), left: 200, top: 0 },
      ])
      .jpeg()
      .withMetadata({ orientation })
      .toBuffer();
  }

  it('speichert Breite und Höhe so, wie das Bild angezeigt wird, und schneidet um den Fokuspunkt zu', async () => {
    t = await createTestApp();
    const m = await upload('hochkant.jpg', await turnedPhoto(6));
    expect([m.width, m.height]).toEqual([200, 400]);

    // Nie größer als das Original – gemessen an der angezeigten Breite
    const wide = await t.app.inject({ method: 'GET', url: `/uploads/${m.filename}?w=300` });
    expect((await sharp(wide.rawPayload).metadata()).width).toBe(200);

    // Fokus ganz unten (blau): ein breiter Streifen muss ganz blau sein
    await t.req({ method: 'PATCH', url: `/api/admin/media/${m.id}`, cookie: t.token, payload: { focusX: 0.5, focusY: 1 } });
    const crop = await t.app.inject({ method: 'GET', url: `/uploads/${m.filename}?w=200&h=100` });
    expect(crop.statusCode).toBe(200);
    const { channels } = await sharp(crop.rawPayload).stats();
    expect(channels[2]!.mean).toBeGreaterThan(200);
    expect(channels[0]!.mean).toBeLessThan(50);

    // AVIF dreht nicht per EXIF, sondern mit einer eigenen Angabe („irot“) – auch die zählt
    const avif = await upload('hochkant.avif', await base('avif').withMetadata({ orientation: 6 }).toBuffer());
    expect([avif.width, avif.height]).toEqual([20, 40]);
  });

  it('korrigiert die Maße schon gespeicherter gedrehter Fotos nach dem Start im Hintergrund (einmalig, wiederholbar)', async () => {
    t = await createTestApp();
    const m = await upload('alt.jpg', await turnedPhoto(6));
    const straight = await upload('gerade.jpg', await turnedPhoto(1));
    // WebP trägt EXIF hinter den Bilddaten – gelesen wird nur dieser Abschnitt
    const webp = await upload('alt.webp', await sharp({ create: { width: 60, height: 30, channels: 3, background: '#a33' } }).webp().withMetadata({ orientation: 6 }).toBuffer());
    expect([webp.width, webp.height]).toEqual([30, 60]);
    // So hatte 0.6.0 gespeichert: Maße wie in der Datei
    t.ctx.db.prepare('UPDATE media SET width = 400, height = 200 WHERE id = ?').run(m.id);
    t.ctx.db.prepare('UPDATE media SET width = 60, height = 30 WHERE id = ?').run(webp.id);
    t.ctx.settings.set('media_rotation_fixed', false);

    // Der Start wartet nicht darauf: erst nach dem Lauschen, im Hintergrund
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    await vi.waitFor(() => expect(t.ctx.settings.get('media_rotation_fixed', false)).toBe(true), { timeout: 5000 });
    expect(t.ctx.media.get(m.id)).toMatchObject({ width: 200, height: 400 });
    expect(t.ctx.media.get(webp.id)).toMatchObject({ width: 30, height: 60 });
    expect(t.ctx.media.get(straight.id)).toMatchObject({ width: 400, height: 200 });
    expect(await t.ctx.media.fixRotatedSizes()).toBe(0);
  });
});

describe('Bild-Varianten', () => {
  it('wer massenhaft Größen eines Bildes abruft, verdrängt seine eigenen – nicht die der Besucher', async () => {
    t = await createTestApp();
    const m = await upload('gross.png', await sharp({ create: { width: 1000, height: 500, channels: 3, background: '#468' } }).png().toBuffer());
    const dir = t.ctx.media.variantsDir;
    const get = (query: string, ip: string) => t.app.inject({ method: 'GET', url: `/uploads/${m.filename}${query}`, remoteAddress: ip });

    // Drei Besucher, drei Größen der Website
    for (const [i, w] of [800, 400, 1000].entries()) expect((await get(`?w=${w}&format=webp`, `203.0.113.${i + 1}`)).statusCode).toBe(200);
    const site = fs.readdirSync(dir);
    expect(site).toHaveLength(3);

    // Einer ruft 70 Unsinnsgrößen ab – mehr, als pro Bild Platz haben
    for (let w = 20; w < 20 + 10 * 70; w += 10) expect((await get(`?w=${w}`, '198.51.100.7')).statusCode).toBe(200);
    const after = fs.readdirSync(dir);
    expect(after).toHaveLength(60);
    for (const f of site) expect(after).toContain(f);
  }, 30_000);
});

describe('Einbetten und Meldungen', () => {
  it('hochgeladene PDFs darf jede Website einbetten, das Backend nicht', async () => {
    t = await createTestApp();
    const pdf = await upload('speisekarte.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'));
    const res = await t.app.inject({ method: 'GET', url: `/uploads/${pdf.filename}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-frame-options']).toBeUndefined();
    expect(res.headers['content-security-policy']).toContain('frame-ancestors *');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    const admin = await t.app.inject({ method: 'GET', url: '/api/meta' });
    expect(admin.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(admin.headers['x-frame-options']).toBeDefined();
  });

  it('Fehler des Frameworks kommen auf Deutsch an – zu große Uploads mit der Grenze', async () => {
    t = await createTestApp();
    const boundary = '----elysium';
    const big = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="gross.png"\r\nContent-Type: image/png\r\n\r\n`),
      Buffer.alloc(26 * 1024 * 1024),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await t.req({ method: 'POST', url: '/api/admin/media', cookie: t.token, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: big });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ message: 'Die Datei ist zu groß (max. 25 MB).' });

    const put = (headers: Record<string, string>, payload: string) => t.req({ method: 'PUT', url: '/api/admin/backups/settings', cookie: t.token, headers, payload });
    expect((await put({ 'content-type': 'application/json' }, '{kaputt')).json()).toMatchObject({ message: 'Die Anfrage enthält kein gültiges JSON.' });
    expect((await put({ 'content-type': 'text/xml' }, '<a/>')).json()).toMatchObject({ message: 'Dieses Datenformat wird hier nicht angenommen.' });
    expect((await put({ 'content-type': 'application/json' }, JSON.stringify({ x: 'a'.repeat(3 * 1024 * 1024) }))).json()).toMatchObject({ message: 'Die Anfrage ist zu groß.' });
  });
});

describe('Präparierte Bilder', () => {
  /** Muss schnell fertig sein – entweder mit Ergebnis oder mit der Meldung „ungewöhnlich aufgebaut“ */
  function quick(buf: Buffer) {
    const start = performance.now();
    let outcome: 'ok' | 'rejected' = 'ok';
    try {
      stripLocation(buf);
    } catch (err) {
      expect(err).toBeInstanceOf(ImageTooComplexError);
      outcome = 'rejected';
    }
    expect(performance.now() - start).toBeLessThan(1000);
    return outcome;
  }
  const box = (type: string, body: Buffer) => {
    const h = Buffer.alloc(8);
    h.writeUInt32BE(8 + body.length);
    h.write(type, 4, 'latin1');
    return Buffer.concat([h, body]);
  };
  /** AVIF, dessen iloc-Einträge aus lauter Ausdehnungen ohne Bytes bestehen (alle Größenfelder 0) */
  function avifBomb(items: number, entryId: number, pad = 0) {
    const infe = Buffer.concat([Buffer.from([2, 0, 0, 0, 0, 1, 0, 0]), Buffer.from('Exif', 'latin1'), Buffer.from([0])]);
    const iinf = box('iinf', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1]), box('infe', infe)]));
    const entry = Buffer.from([0, entryId, 0, 0, 0xff, 0xff]);
    const head = Buffer.from([0, 0, 0, 0, 0, 0, (items >> 8) & 255, items & 255]);
    const iloc = box('iloc', Buffer.concat([head, ...Array<Buffer>(items).fill(entry)]));
    return Buffer.concat([box('ftyp', Buffer.from('avifmif1miafavif', 'latin1')), box('meta', Buffer.concat([Buffer.alloc(4), iinf, iloc])), Buffer.alloc(pad)]);
  }

  it('AVIF mit leeren Ausdehnungen legt den Server nicht lahm', () => {
    quick(avifBomb(10_000, 2));
    quick(avifBomb(60_000, 2));
    quick(avifBomb(1, 1, 5_000_000));
  });

  it('viele Metadaten-Abschnitte in JPEG und WebP: kein Kopieren der ganzen Datei je Abschnitt', () => {
    const jpeg = (ns: string) => {
      const body = Buffer.from(ns, 'latin1');
      const seg = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), body]);
      seg.writeUInt16BE(body.length + 2, 2);
      return Buffer.concat([Buffer.from([0xff, 0xd8]), ...Array<Buffer>(3000).fill(seg), Buffer.from([0xff, 0xda]), Buffer.alloc(20_000_000)]);
    };
    quick(jpeg('http://ns.adobe.com/xap/1.0/\0x'));
    quick(jpeg('Exif\0\0MM\0\x2a\0\0\0\x08\0\0'));
    const junk = Buffer.concat([Buffer.from('JUNK', 'latin1'), Buffer.alloc(4), Buffer.alloc(20_000_000)]);
    junk.writeUInt32LE(20_000_000, 4);
    quick(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), ...Array<Buffer>(3000).fill(Buffer.from('EXIF\0\0\0\0', 'latin1')), junk]));
  });

  it('PNG mit vielen gepackten XMP-Blöcken: Entpacken ist insgesamt begrenzt', () => {
    const xmp = zlib.deflateSync(Buffer.alloc(4 * 1024 * 1024 - 10, 0x20), { level: 9 });
    const data = Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0', 'latin1'), xmp]);
    const chunk = Buffer.alloc(12 + data.length);
    chunk.writeUInt32BE(data.length);
    chunk.write('zTXt', 4, 'latin1');
    data.copy(chunk, 8);
    quick(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...Array<Buffer>(200).fill(chunk)]));
    // Ein einzelner großer (gepackter) XMP-Block in einer kleinen Datei ist erlaubt
    expect(quick(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk]))).toBe('ok');
  });

  it('Hochladen eines präparierten Bildes: schnell, und nie ein „Interner Serverfehler“', async () => {
    t = await createTestApp();
    for (const buf of [avifBomb(1, 1, 3_000_000), avifBomb(30_000, 1)]) {
      const start = performance.now();
      const res = await t.req({
        method: 'POST',
        url: '/api/admin/media',
        cookie: t.token,
        headers: { 'content-type': 'multipart/form-data; boundary=----e' },
        payload: Buffer.concat([Buffer.from('------e\r\nContent-Disposition: form-data; name="file"; filename="x.avif"\r\nContent-Type: image/avif\r\n\r\n'), buf, Buffer.from('\r\n------e--\r\n')]),
      });
      expect(performance.now() - start).toBeLessThan(2000);
      expect(res.statusCode).toBeLessThan(500);
    }
  });
});
