import { ImageTooComplexError, stripLocation, swapsSides } from '../lib/exif';
import { readImageSize } from '../lib/image-size';
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { badRequest, conflict, notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';
import type { MediaFolder, MediaRecord } from '../core/types';
import { MAX_PIXELS } from './images';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Steuerzeichen und Zeichen, die die Schreibrichtung umdrehen (U+200E/F, U+202A–U+202E, U+2066–U+2069): Mit ihnen sähe
 * „bild<RLO>gnp.exe“ in der Mediathek aus wie „bildexe.png“. Raus aus jedem Dateinamen.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export const cleanMediaName = (name: string) => name.replace(UNSAFE_NAME_CHARS, '');
const MAX_IMAGE_SIDE = 16_000;
const MAX_FOLDERS = 500;
const MAX_FOLDER_DEPTH = 6;

/** Ordnernamen: eine Zeile, ohne Schrägstriche (die trennen Pfade wie „Team/Portraits“) */
export function cleanFolderName(raw: string): string {
  const name = raw.replace(/[\u0000-\u001f\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw badRequest('Bitte gib dem Ordner einen Namen.');
  return name;
}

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
  folder_id: number | null;
  created_at: string;
}

interface FolderRow {
  id: number;
  parent_id: number | null;
  name: string;
  files: number;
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
  folderId: r.folder_id,
  createdAt: r.created_at,
});

export class MediaService {
  constructor(
    private readonly db: DB,
    readonly uploadsDir: string,
  ) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  /** `folder`: nur dieser Ordner (null = oberste Ebene); ohne Angabe alle Dateien */
  list(opts: { q?: string; kind?: 'image' | 'document' | 'video'; folder?: number | null; limit: number; offset: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.folder !== undefined) {
      where.push('folder_id IS ?');
      params.push(opts.folder);
    }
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

  store(input: Buffer, originalName: string, userId: number | null, folderId: number | null = null): MediaRecord {
    if (folderId !== null) this.requireFolder(folderId);
    // Fotos ohne Standort speichern: Das Original ist öffentlich abrufbar
    let scrubbed: ReturnType<typeof stripLocation>;
    try {
      scrubbed = stripLocation(input);
    } catch (err) {
      // Präparierte oder sehr ungewöhnliche Datei: nicht ungeprüft annehmen (könnte einen Standort enthalten)
      if (err instanceof ImageTooComplexError) throw badRequest(err.message);
      throw err;
    }
    const { buf, orientation } = scrubbed;
    if (buf.length === 0) throw badRequest('Die Datei ist leer.');
    if (buf.length > MAX_UPLOAD_BYTES) throw badRequest('Die Datei ist zu groß (max. 25 MB).');
    const type = detectType(buf);
    if (!type) throw badRequest('Dateityp nicht erlaubt. Erlaubt sind JPG, PNG, GIF, WebP, AVIF, PDF und MP4.');

    let width: number | null = null;
    let height: number | null = null;
    if (type.mime.startsWith('image/')) {
      try {
        const dim = readImageSize(buf);
        // Hochkant fotografiert, aber quer gespeichert: Maße so, wie das Bild angezeigt wird (und Varianten entstehen)
        [width, height] = swapsSides(orientation) ? [dim.height ?? null, dim.width ?? null] : [dim.width ?? null, dim.height ?? null];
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

    const cleanName = cleanMediaName(path.basename(originalName)).slice(0, 200) || `datei.${type.ext}`;
    const res = this.db
      .prepare(
        'INSERT INTO media (filename, original_name, mime, size, width, height, alt, folder_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(filename, cleanName, type.mime, buf.length, width, height, '', folderId, userId, now());
    return this.get(Number(res.lastInsertRowid))!;
  }

  update(id: number, patch: { alt?: string; originalName?: string; focusX?: number | null; focusY?: number | null; folderId?: number | null }) {
    const media = this.get(id);
    if (!media) throw notFound('Datei nicht gefunden.');
    if (patch.folderId != null) this.requireFolder(patch.folderId);
    this.db
      .prepare('UPDATE media SET alt = ?, original_name = ?, focus_x = ?, focus_y = ?, folder_id = ? WHERE id = ?')
      .run(
        patch.alt ?? media.alt,
        patch.originalName ?? media.originalName,
        patch.focusX === undefined ? media.focusX : patch.focusX,
        patch.focusY === undefined ? media.focusY : patch.focusY,
        patch.folderId === undefined ? media.folderId : patch.folderId,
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

  // ---------------------------------------------------------------- Ordner

  private folderRows(): FolderRow[] {
    return this.db
      .prepare('SELECT f.id, f.parent_id, f.name, (SELECT COUNT(*) FROM media m WHERE m.folder_id = f.id) AS files FROM media_folders f')
      .all() as FolderRow[];
  }

  /** Alle Ordner, nach Pfad sortiert */
  folders(): MediaFolder[] {
    const rows = this.folderRows();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const pathOf = (row: FolderRow) => {
      const names: string[] = [];
      for (let cur: FolderRow | undefined = row, i = 0; cur && i <= MAX_FOLDER_DEPTH; i++) {
        names.unshift(cur.name);
        cur = cur.parent_id === null ? undefined : byId.get(cur.parent_id);
      }
      return names;
    };
    return rows
      .map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, path: pathOf(r), files: r.files }))
      .sort((a, b) => a.path.join('/').localeCompare(b.path.join('/'), 'de', { numeric: true }));
  }

  requireFolder(id: number): MediaFolder {
    const folder = this.folders().find((f) => f.id === id);
    if (!folder) throw notFound('Diesen Ordner gibt es nicht (mehr).');
    return folder;
  }

  private assertFreeName(parentId: number | null, name: string, exceptId: number | null = null) {
    const taken = this.db.prepare('SELECT 1 FROM media_folders WHERE parent_id IS ? AND lower(name) = lower(?) AND id IS NOT ?').get(parentId, name, exceptId);
    if (taken) throw conflict(`Hier gibt es schon einen Ordner „${name}“.`);
  }

  /** Ordner samt allen Unterordnern */
  private folderSubtree(id: number): number[] {
    const rows = this.folderRows();
    const ids = [id];
    for (let i = 0; i < ids.length; i++) for (const r of rows) if (r.parent_id === ids[i]) ids.push(r.id);
    return ids;
  }

  createFolder(rawName: string, parentId: number | null): MediaFolder {
    const name = cleanFolderName(rawName);
    const all = this.folders();
    if (all.length >= MAX_FOLDERS) throw badRequest(`Mehr als ${MAX_FOLDERS} Ordner sind nicht möglich.`);
    if (parentId !== null) {
      const parent = all.find((f) => f.id === parentId);
      if (!parent) throw notFound('Den übergeordneten Ordner gibt es nicht (mehr).');
      if (parent.path.length >= MAX_FOLDER_DEPTH) throw badRequest(`Ordner lassen sich höchstens ${MAX_FOLDER_DEPTH} Ebenen tief verschachteln.`);
    }
    this.assertFreeName(parentId, name);
    const res = this.db.prepare('INSERT INTO media_folders (parent_id, name, created_at) VALUES (?, ?, ?)').run(parentId, name, now());
    return this.requireFolder(Number(res.lastInsertRowid));
  }

  /** Umbenennen und/oder in einen anderen Ordner verschieben */
  updateFolder(id: number, patch: { name?: string; parentId?: number | null }): MediaFolder {
    const folder = this.requireFolder(id);
    const name = patch.name === undefined ? folder.name : cleanFolderName(patch.name);
    const parentId = patch.parentId === undefined ? folder.parentId : patch.parentId;
    if (parentId !== folder.parentId) {
      const subtree = this.folderSubtree(id);
      if (parentId !== null) {
        if (subtree.includes(parentId)) throw badRequest('Ein Ordner kann nicht in sich selbst verschoben werden.');
        const all = this.folders();
        const parent = all.find((f) => f.id === parentId);
        if (!parent) throw notFound('Den Zielordner gibt es nicht (mehr).');
        const height = Math.max(...all.filter((f) => subtree.includes(f.id)).map((f) => f.path.length)) - folder.path.length + 1;
        if (parent.path.length + height > MAX_FOLDER_DEPTH) throw badRequest(`Ordner lassen sich höchstens ${MAX_FOLDER_DEPTH} Ebenen tief verschachteln.`);
      }
    }
    this.assertFreeName(parentId, name, id);
    this.db.prepare('UPDATE media_folders SET name = ?, parent_id = ? WHERE id = ?').run(name, parentId, id);
    return this.requireFolder(id);
  }

  /**
   * Ordner auflösen: Er und seine Unterordner verschwinden, die Dateien darin bleiben erhalten und liegen danach
   * eine Ebene höher.
   */
  deleteFolder(id: number): { folder: MediaFolder; moved: number } {
    return this.db.transaction(() => {
      const folder = this.requireFolder(id);
      const ids = this.folderSubtree(id);
      const marks = ids.map(() => '?').join(',');
      const moved = this.db.prepare(`UPDATE media SET folder_id = ? WHERE folder_id IN (${marks})`).run(folder.parentId, ...ids).changes;
      // Von unten nach oben: MySQL löst höchstens 15 Ebenen auf einmal auf
      const remove = this.db.prepare('DELETE FROM media_folders WHERE id = ?');
      for (const x of [...ids].reverse()) remove.run(x);
      return { folder, moved };
    })();
  }

  /** Dateien in einen Ordner legen (null = oberste Ebene). Gibt zurück, wie viele es gab. */
  move(ids: number[], folderId: number | null): number {
    if (folderId !== null) this.requireFolder(folderId);
    const unique = [...new Set(ids)];
    if (unique.length === 0) return 0;
    return this.db.prepare(`UPDATE media SET folder_id = ? WHERE id IN (${unique.map(() => '?').join(',')})`).run(folderId, ...unique).changes;
  }

  /**
   * Ordner über seinen Pfad finden („Team/Portraits“). Mit `create` werden fehlende Ebenen angelegt.
   * null = oberste Ebene (leerer Pfad) oder nicht gefunden.
   */
  folderByPath(path: string | string[], create = false): number | null {
    const names = (Array.isArray(path) ? path : path.split('/')).map((n) => n.trim()).filter(Boolean);
    let parentId: number | null = null;
    for (const raw of names.slice(0, MAX_FOLDER_DEPTH)) {
      const name = cleanFolderName(raw);
      const found = this.db.prepare('SELECT id FROM media_folders WHERE parent_id IS ? AND lower(name) = lower(?)').get(parentId, name) as { id: number } | undefined;
      if (found) parentId = found.id;
      else if (create) parentId = this.createFolder(name, parentId).id;
      else return null;
    }
    return parentId;
  }

  /**
   * Maße gedrehter Fotos nachträglich richtigstellen (bis 0.6.0 wurden sie so gespeichert, wie sie in der Datei liegen,
   * nicht wie sie angezeigt werden). Rechnet aus der Datei nach – mehrfaches Ausführen ändert nichts mehr.
   * Läuft nach dem Start im Hintergrund: in kleinen Portionen, liest je Datei nur Kopf bzw. EXIF-Abschnitt und gibt
   * zwischendurch den Server frei – auch große Mediatheken verzögern so den Start nicht.
   * Gibt zurück, wie viele Bilder korrigiert wurden.
   */
  async fixRotatedSizes(): Promise<number> {
    const rows = this.db
      .prepare("SELECT id, filename, width, height FROM media WHERE mime IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif') AND width IS NOT NULL AND height IS NOT NULL")
      .all() as { id: number; filename: string; width: number; height: number }[];
    let fixed = 0;
    for (let i = 0; i < rows.length; i++) {
      if (i % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
      if (!this.db.open) break; // Server wird gerade beendet
      const row = rows[i]!;
      try {
        const sides = await rotatedSides(path.join(this.uploadsDir, row.filename));
        if (!sides || (row.width === sides.width && row.height === sides.height)) continue;
        this.db.prepare('UPDATE media SET width = ?, height = ? WHERE id = ?').run(sides.width, sides.height, row.id);
        this.clearVariants(row.filename);
        fixed++;
      } catch {
        /* Datei fehlt oder ist unlesbar – bleibt, wie es ist */
      }
    }
    return fixed;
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

  /** Zwischengespeicherte Bildgrößen eines Bildes verwerfen (z. B. nachdem die Datei bereinigt wurde) */
  clearVariants(filename: string) {
    const dir = this.variantsDir;
    if (!fs.existsSync(dir)) return;
    const stem = filename.replace(/\.[^.]+$/, '');
    for (const f of fs.readdirSync(dir)) if (f.startsWith(`${stem}_`)) fs.rmSync(path.join(dir, f), { force: true });
  }
}

/** Anfang einer Datei (bzw. ab `at`), höchstens `length` Bytes */
async function readPart(fh: fs.promises.FileHandle, at: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, at);
  return buf.subarray(0, bytesRead);
}

/**
 * Angezeigte Maße eines gedrehten Bildes (Breite und Höhe getauscht), null = nicht gedreht. Liest nur, was nötig ist:
 * den Dateianfang, bei WebP zusätzlich den EXIF-Abschnitt (der oft hinter den Bilddaten steht).
 */
async function rotatedSides(file: string): Promise<{ width: number; height: number } | null> {
  const HEAD = 256 * 1024;
  const fh = await fs.promises.open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const head = await readPart(fh, 0, Math.min(size, HEAD));
    let probe = head;
    if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') {
      // Abschnitte von Kopf zu Kopf überspringen, nur EXIF lesen
      probe = Buffer.alloc(0);
      for (let pos = 12, n = 0; pos + 8 <= size && n < 1000; n++) {
        const header = await readPart(fh, pos, 8);
        if (header.length < 8) break;
        const length = header.readUInt32LE(4);
        if (header.toString('latin1', 0, 4) === 'EXIF' && length <= 1024 * 1024) {
          const chunk = await readPart(fh, pos, 8 + length);
          probe = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), chunk]);
          break;
        }
        pos += 8 + length + (length & 1);
      }
    }
    if (!swapsSides(stripLocation(probe).orientation)) return null;
    let dim: { width?: number; height?: number };
    try {
      dim = readImageSize(head);
    } catch {
      dim = readImageSize(await readPart(fh, 0, size)); // Maße erst hinter dem Anfang (selten, nur gedrehte Bilder)
    }
    return dim.width && dim.height ? { width: dim.height, height: dim.width } : null;
  } finally {
    await fh.close();
  }
}
