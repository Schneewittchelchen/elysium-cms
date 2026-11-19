import fs from 'node:fs';
import path from 'node:path';
import { imageSize } from 'image-size';
import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { badRequest, notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';
import type { MediaRecord } from '../core/types';
import { MAX_PIXELS } from './images';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_SIDE = 16_000;

interface Signature {
  mime: string;
  ext: string;
  test(b: Buffer): boolean;
}

/**
 * Dateityp wird anhand der Bytes erkannt, nicht anhand von Endung oder Header.
 * SVG ist bewusst nicht erlaubt (kann Skripte enthalten).
 */
const SIGNATURES: Signature[] = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/gif', ext: 'gif', test: (b) => b.subarray(0, 4).toString('ascii') === 'GIF8' },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
  { mime: 'image/avif', ext: 'avif', test: (b) => b.subarray(4, 12).toString('ascii') === 'ftypavif' },
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString('ascii') === '%PDF-' },
  { mime: 'video/mp4', ext: 'mp4', test: (b) => b.subarray(4, 8).toString('ascii') === 'ftyp' && /^(isom|iso2|mp41|mp42|avc1|M4V )$/.test(b.subarray(8, 12).toString('ascii')) },
];

export const ACCEPTED_MIME = SIGNATURES.map((s) => s.mime);

export function detectType(buf: Buffer): Signature | null {
  if (buf.length < 12) return null;
  return SIGNATURES.find((s) => s.test(buf)) ?? null;
}

interface Row {
  id: number;
  filename: string;
  original_name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string;
  focus_x: number | null;
  focus_y: number | null;
  created_at: string;
}

const toMedia = (r: Row): MediaRecord => ({
  id: r.id,
  filename: r.filename,
  originalName: r.original_name,
  mime: r.mime,
  size: r.size,
  width: r.width,
  height: r.height,
  alt: r.alt,
  url: `/uploads/${r.filename}`,
  focusX: r.focus_x,
  focusY: r.focus_y,
  createdAt: r.created_at,
});

export class MediaService {
  constructor(
    private readonly db: DB,
    private readonly uploadsDir: string,
  ) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  list(opts: { q?: string; kind?: 'image' | 'document' | 'video'; limit: number; offset: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.q) {
      where.push('(original_name LIKE ? ESCAPE \'\\\' OR alt LIKE ? ESCAPE \'\\\')');
      const like = `%${opts.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      params.push(like, like);
    }
    if (opts.kind === 'image') where.push("mime LIKE 'image/%'");
    if (opts.kind === 'video') where.push("mime LIKE 'video/%'");
    if (opts.kind === 'document') where.push("mime NOT LIKE 'image/%' AND mime NOT LIKE 'video/%'");
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS c FROM media ${clause}`).get(...params) as { c: number }).c;
    const items = (
      this.db
        .prepare(`SELECT * FROM media ${clause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...params, opts.limit, opts.offset) as Row[]
    ).map(toMedia);
    return { items, total };
  }

  get(id: number): MediaRecord | null {
    const row = this.db.prepare('SELECT * FROM media WHERE id = ?').get(id) as Row | undefined;
    return row ? toMedia(row) : null;
  }

  getMany(ids: number[]): Map<number, MediaRecord> {
    if (ids.length === 0) return new Map();
    const unique = [...new Set(ids)];
    const rows = this.db
      .prepare(`SELECT * FROM media WHERE id IN (${unique.map(() => '?').join(',')})`)
      .all(...unique) as Row[];
    return new Map(rows.map((r) => [r.id, toMedia(r)]));
  }

  exists(id: number) {
    return !!this.db.prepare('SELECT 1 FROM media WHERE id = ?').get(id);
  }

  store(buf: Buffer, originalName: string, userId: number | null): MediaRecord {
    if (buf.length === 0) throw badRequest('Die Datei ist leer.');
    if (buf.length > MAX_UPLOAD_BYTES) throw badRequest('Die Datei ist zu groß (max. 25 MB).');
    const type = detectType(buf);
    if (!type) throw badRequest('Dateityp nicht erlaubt. Erlaubt sind JPG, PNG, GIF, WebP, AVIF, PDF und MP4.');

    let width: number | null = null;
    let height: number | null = null;
    if (type.mime.startsWith('image/')) {
      try {
        const dim = imageSize(buf);
        width = dim.width ?? null;
        height = dim.height ?? null;
      } catch {
        throw badRequest('Das Bild konnte nicht gelesen werden.');
      }
      // Winzige Datei, riesige Abmessungen = Dekompressionsbombe: würde beim Verkleinern den Speicher sprengen
      if (width && height && (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_PIXELS)) {
        throw badRequest(`Das Bild ist zu groß (${width} × ${height} px). Erlaubt sind höchstens ${MAX_PIXELS / 1_000_000} Megapixel.`);
      }
    }

    const filename = `${randomToken(12).replace(/[^a-zA-Z0-9]/g, 'x')}.${type.ext}`;
    fs.writeFileSync(path.join(this.uploadsDir, filename), buf, { flag: 'wx', mode: 0o640 });

    const cleanName = path.basename(originalName).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || `datei.${type.ext}`;
    const res = this.db
      .prepare(
        'INSERT INTO media (filename, original_name, mime, size, width, height, alt, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(filename, cleanName, type.mime, buf.length, width, height, '', userId, now());
    return this.get(Number(res.lastInsertRowid))!;
  }

  update(id: number, patch: { alt?: string; originalName?: string; focusX?: number | null; focusY?: number | null }) {
    const media = this.get(id);
    if (!media) throw notFound('Datei nicht gefunden.');
    this.db
      .prepare('UPDATE media SET alt = ?, original_name = ?, focus_x = ?, focus_y = ? WHERE id = ?')
      .run(
        patch.alt ?? media.alt,
        patch.originalName ?? media.originalName,
        patch.focusX === undefined ? media.focusX : patch.focusX,
        patch.focusY === undefined ? media.focusY : patch.focusY,
        id,
      );
    if (patch.focusX !== undefined || patch.focusY !== undefined) this.clearVariants(media.filename);
    return this.get(id)!;
  }

  delete(id: number) {
    const media = this.get(id);
    if (!media) throw notFound('Datei nicht gefunden.');
    this.db.prepare('DELETE FROM media WHERE id = ?').run(id);
    const file = path.join(this.uploadsDir, media.filename);
    if (path.dirname(file) === path.resolve(this.uploadsDir)) fs.rmSync(file, { force: true });
    this.clearVariants(media.filename);
    return media;
  }

  getByFilename(filename: string): MediaRecord | null {
    const row = this.db.prepare('SELECT * FROM media WHERE filename = ?').get(filename) as Row | undefined;
    return row ? toMedia(row) : null;
  }

  filePath(media: MediaRecord) {
    return path.join(this.uploadsDir, media.filename);
  }

  get variantsDir() {
    return path.join(this.uploadsDir, '.variants');
  }

  private clearVariants(filename: string) {
    const dir = this.variantsDir;
    if (!fs.existsSync(dir)) return;
    const stem = filename.replace(/\.[^.]+$/, '');
    for (const f of fs.readdirSync(dir)) if (f.startsWith(`${stem}_`)) fs.rmSync(path.join(dir, f), { force: true });
  }
}
