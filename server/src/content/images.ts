import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { MediaRecord } from '../core/types';

/**
 * Bild-Varianten on the fly: /uploads/datei.jpg?w=800&h=450&fit=cover&format=webp&q=80
 * Werte werden gerundet und begrenzt, damit niemand beliebig viele Varianten erzeugen kann.
 * Varianten landen im Cache-Ordner und werden beim nächsten Abruf direkt ausgeliefert.
 */
export interface ImageParams {
  w?: number;
  h?: number;
  fit: 'cover' | 'contain' | 'inside';
  format?: 'webp' | 'avif' | 'jpeg' | 'png';
  q: number;
}

const MAX = 2560;
const round = (n: number) => Math.min(MAX, Math.max(16, Math.round(n / 10) * 10));

export function parseImageParams(query: Record<string, unknown>): ImageParams | null {
  const num = (v: unknown) => (typeof v === 'string' && /^\d{1,5}$/.test(v) ? Number(v) : undefined);
  const w = num(query.w);
  const h = num(query.h);
  const format = typeof query.format === 'string' && ['webp', 'avif', 'jpeg', 'jpg', 'png'].includes(query.format) ? query.format : undefined;
  if (w === undefined && h === undefined && !format) return null;
  const fit = query.fit === 'contain' ? 'contain' : query.fit === 'inside' ? 'inside' : 'cover';
  const q = num(query.q);
  return {
    w: w !== undefined ? round(w) : undefined,
    h: h !== undefined ? round(h) : undefined,
    fit,
    format: format === 'jpg' ? 'jpeg' : (format as ImageParams['format']),
    q: q !== undefined ? Math.min(95, Math.max(30, Math.round(q / 5) * 5)) : 80,
  };
}

export const RESIZABLE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);

const MIME: Record<string, string> = { webp: 'image/webp', avif: 'image/avif', jpeg: 'image/jpeg', png: 'image/png' };

/** Liefert Pfad + MIME einer (ggf. neu erzeugten) Variante. */
export async function variant(media: MediaRecord, source: string, cacheDir: string, p: ImageParams) {
  const ext = p.format ?? media.filename.split('.').pop()!;
  const stem = media.filename.replace(/\.[^.]+$/, '');
  const key = `${stem}_${p.w ?? 0}x${p.h ?? 0}_${p.fit}_q${p.q}.${ext === 'jpeg' ? 'jpg' : ext}`;
  const target = path.join(cacheDir, key);
  const mime = p.format ? MIME[p.format]! : media.mime;
  if (fs.existsSync(target)) return { file: target, mime };

  fs.mkdirSync(cacheDir, { recursive: true });
  let img = sharp(source, { animated: false }).rotate();

  if (p.w && p.h && p.fit === 'cover' && media.width && media.height) {
    // Zuschnitt um den Fokuspunkt statt stur in der Mitte
    const scale = Math.max(p.w / media.width, p.h / media.height);
    const rw = Math.ceil(media.width * scale);
    const rh = Math.ceil(media.height * scale);
    const fx = media.focusX ?? 0.5;
    const fy = media.focusY ?? 0.5;
    const left = Math.min(Math.max(0, Math.round(fx * rw - p.w / 2)), rw - p.w);
    const top = Math.min(Math.max(0, Math.round(fy * rh - p.h / 2)), rh - p.h);
    img = img.resize(rw, rh).extract({ left, top, width: p.w, height: p.h });
  } else if (p.w || p.h) {
    img = img.resize({ width: p.w, height: p.h, fit: p.fit === 'contain' ? 'contain' : p.fit === 'inside' ? 'inside' : 'cover', withoutEnlargement: true });
  }

  if (p.format === 'webp') img = img.webp({ quality: p.q });
  else if (p.format === 'avif') img = img.avif({ quality: p.q });
  else if (p.format === 'jpeg') img = img.jpeg({ quality: p.q, mozjpeg: true });
  else if (p.format === 'png') img = img.png();

  const tmp = `${target}.${process.pid}.tmp`;
  await img.toFile(tmp);
  fs.renameSync(tmp, target);
  return { file: target, mime };
}
