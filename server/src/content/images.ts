import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import type { MediaRecord } from '../core/types';
import { HttpError } from '../lib/errors';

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
/**
 * Schutz vor Missbrauch der öffentlichen Varianten-URL (jede neue Variante kostet CPU und Speicherplatz):
 *  - pro Bild höchstens MAX_VARIANTS Varianten bzw. MAX_VARIANT_BYTES – es weichen die am längsten nicht abgerufenen
 *    dessen, der die meisten erzeugt hat (wer flutet, verdrängt seine eigenen)
 *  - nie größer als das Original und nie größer als MAX Pixel Kantenlänge (auch bei reiner Formatumwandlung)
 *  - höchstens MAX_PARALLEL gleichzeitige Umrechnungen, der Rest wartet (begrenzt)
 *  - Bilder über MAX_PIXELS werden nicht dekodiert (Dekompressionsbomben)
 */
export const MAX_VARIANTS = 60;
export const MAX_VARIANT_BYTES = 48 * 1024 * 1024;
export const MAX_PIXELS = 50_000_000;
/**
 * Obergrenze für alle Varianten zusammen (2 GB). Die Grenze pro Bild allein reicht nicht: Wer viele Bilder der Reihe
 * nach mit Unsinnsgrößen abruft, könnte sonst die Festplatte füllen. Verdrängt wird, was am längsten niemand abgerufen hat.
 */
export const variantLimits = { totalBytes: 2 * 1024 * 1024 * 1024 };
// sharp rechnet im Threadpool von Node (4 Threads), den auch Dateizugriffe und das Passwort-Hashing brauchen.
// Zwei gleichzeitige Umrechnungen lassen dem Rest des Servers immer Luft.
const MAX_PARALLEL = 2;
const MAX_WAITING = 100;

let active = 0;
const waiting: (() => void)[] = [];
async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) {
    if (waiting.length >= MAX_WAITING) throw new HttpError(503, 'BUSY', 'Zu viele Bild-Umrechnungen gleichzeitig. Bitte gleich noch einmal versuchen.');
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}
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

interface Plan {
  /** Zielmaße – bereits auf das Original begrenzt */
  w?: number;
  h?: number;
  fit: ImageParams['fit'];
  format?: ImageParams['format'];
  /** Qualität, nur bei verlustbehafteten Formaten von Bedeutung (sonst 0) */
  q: number;
}

/**
 * Anfrage auf das reduzieren, was das Ergebnis wirklich bestimmt. So entstehen für dasselbe Bild nicht viele
 * Dateien unter verschiedenen Namen (z. B. „q“ bei PNG, „fit“ bei nur einer Kante, Größen über dem Original).
 */
function plan(media: MediaRecord, p: ImageParams): Plan {
  const lossy = p.format === 'webp' || p.format === 'avif' || p.format === 'jpeg';
  const q = lossy ? p.q : 0;
  const ow = media.width ?? undefined;
  const oh = media.height ?? undefined;
  let { w, h } = p;
  let fit: Plan['fit'] = w && h ? p.fit : 'cover';
  if (w && h && fit === 'cover' && ow && oh) {
    // Zuschnitt nie größer als das Original: Seitenverhältnis behalten, nur kleiner werden
    const s = Math.min(1, ow / w, oh / h);
    w = Math.max(1, Math.round(w * s));
    h = Math.max(1, Math.round(h * s));
  } else if (w && h && ow && oh) {
    // contain/inside: Der Rahmen wird nie größer, als das Original ihn füllen kann (sonst entstünde aus einem
    // winzigen Bild eine riesige, fast leere Fläche)
    const s = Math.min(1, Math.max(ow / w, oh / h));
    w = Math.max(1, Math.round(w * s));
    h = Math.max(1, Math.round(h * s));
  } else if (w && !h && ow) w = Math.min(w, ow);
  else if (h && !w && oh) h = Math.min(h, oh);
  else if (!w && !h) {
    // Nur Formatumwandlung: trotzdem nie größer als MAX
    w = MAX;
    h = MAX;
    fit = 'inside';
  }
  return { w, h, fit, format: p.format, q };
}

const inflight = new Map<string, Promise<{ file: string; mime: string }>>();

/**
 * Wer (Anschluss, s. `clientNetwork`) welche Variante erzeugt hat. Muss Platz geschaffen werden, weichen zuerst die
 * Varianten dessen, der die meisten hat: Wer mit Unsinnsgrößen flutet, verdrängt so vor allem seine eigenen – nicht
 * die Größen, die die Besucher der Website brauchen. (Nach einem Neustart unbekannt: zählen als eine Gruppe.)
 */
const creators = new Map<string, string>();

/** Liefert Pfad + MIME einer (ggf. neu erzeugten) Variante. `client`: Anschluss der Anfrage (für das Verdrängen) */
export async function variant(media: MediaRecord, source: string, cacheDir: string, params: ImageParams, onCreate?: () => void, client?: string) {
  const p = plan(media, params);
  const ext = p.format ?? media.filename.split('.').pop()!;
  const stem = media.filename.replace(/\.[^.]+$/, '');
  const key = `${stem}_${p.w ?? 0}x${p.h ?? 0}_${p.fit}_q${p.q}.${ext === 'jpeg' ? 'jpg' : ext}`;
  const target = path.join(cacheDir, key);
  const mime = p.format ? MIME[p.format]! : media.mime;

  const hit = fs.statSync(target, { throwIfNoEntry: false });
  if (hit) {
    // Abruf merken (höchstens alle 10 s): Verdrängt wird, was am längsten niemand abgerufen hat
    if (Date.now() - hit.mtimeMs > 10_000) {
      try {
        const now = new Date();
        fs.utimesSync(target, now, now);
      } catch {
        /* nur eine Optimierung */
      }
    }
    return { file: target, mime };
  }

  // Dieselbe Variante wird gerade schon erzeugt → mitwarten statt doppelt rechnen
  const running = inflight.get(target);
  if (running) return running;

  fs.mkdirSync(cacheDir, { recursive: true });
  onCreate?.(); // z. B. Limit pro IP – darf werfen
  const job = (async () => {
    // Platz erst schaffen, wenn das Erzeugen wirklich an der Reihe ist: Wird die Anfrage wegen Überlast abgewiesen,
    // soll dafür keine vorhandene Variante verschwunden sein
    const result = await withSlot(() => {
      evict(cacheDir, stem);
      return render(media, source, target, mime, p);
    });
    if (client) creators.set(target, client);
    // Nach dem Erzeugen noch einmal: Erst jetzt steht fest, wie groß die neue Variante ist
    evict(cacheDir, stem, key);
    evictOverall(cacheDir, key, fs.statSync(target, { throwIfNoEntry: false })?.size ?? 0);
    return result;
  })().finally(() => inflight.delete(target));
  inflight.set(target, job);
  return job;
}

/**
 * Platz schaffen: pro Bild höchstens MAX_VARIANTS Dateien und MAX_VARIANT_BYTES. (Ein hartes „voll“ könnten Fremde
 * ausnutzen, um mit Unsinnsgrößen das Kontingent zu füllen – dann bekämen die echten Größen der Website Fehler.)
 */
function evict(cacheDir: string, stem: string, keep?: string) {
  const all = variantFiles(cacheDir, `${stem}_`);
  const files = all.filter((x) => x.f !== keep);
  // Vor dem Erzeugen muss Platz für eine weitere Datei sein; danach (keep) zählt die neue schon mit
  let count = all.length;
  let bytes = all.reduce((n, x) => n + x.size, 0);
  while (files.length && ((keep ? count > MAX_VARIANTS : count >= MAX_VARIANTS) || bytes > MAX_VARIANT_BYTES)) {
    const victim = files.splice(files.indexOf(pickVictim(cacheDir, files)), 1)[0]!;
    count--;
    bytes -= victim.size;
    removeVariant(cacheDir, victim.f);
  }
}

/** Welche Variante weicht? Die am längsten nicht abgerufene dessen, der die meisten erzeugt hat (`files`: älteste zuerst) */
function pickVictim<T extends { f: string }>(cacheDir: string, files: T[]): T {
  const ownerOf = (f: string) => creators.get(path.join(cacheDir, f)) ?? '';
  const counts = new Map<string, number>();
  for (const x of files) counts.set(ownerOf(x.f), (counts.get(ownerOf(x.f)) ?? 0) + 1);
  // Gleichstand: der mit der ältesten Variante (Reihenfolge der Map = Reihenfolge der Dateien)
  let top = '';
  let most = 0;
  for (const [owner, n] of counts) if (n > most) [top, most] = [owner, n];
  return files.find((x) => ownerOf(x.f) === top)!;
}

function removeVariant(cacheDir: string, f: string) {
  fs.rmSync(path.join(cacheDir, f), { force: true });
  creators.delete(path.join(cacheDir, f));
}

/** Fertige Varianten (optional nur die eines Bildes), älteste zuerst */
function variantFiles(cacheDir: string, prefix = '') {
  return fs
    .readdirSync(cacheDir)
    .filter((f) => f.startsWith(prefix) && !f.endsWith('.tmp'))
    .map((f) => {
      const st = fs.statSync(path.join(cacheDir, f), { throwIfNoEntry: false });
      return { f, t: st?.mtimeMs ?? 0, size: st?.size ?? 0 };
    })
    .sort((a, b) => a.t - b.t);
}

/** Geschätzter Gesamtumfang je Ordner – so muss nicht bei jeder neuen Variante der ganze Ordner gelesen werden */
const totals = new Map<string, number>();

/** Alle Varianten zusammen unter `variantLimits.totalBytes` halten (die eben erzeugte bleibt) */
function evictOverall(cacheDir: string, keep: string, added: number) {
  const known = totals.get(cacheDir);
  if (known !== undefined && known + added <= variantLimits.totalBytes) return void totals.set(cacheDir, known + added);
  // Unbekannt oder über der Grenze: nachzählen (die Schätzung kennt z. B. gelöschte Bilder nicht) und aufräumen
  const files = variantFiles(cacheDir);
  let total = files.reduce((n, x) => n + x.size, 0);
  if (total > variantLimits.totalBytes) {
    // Etwas Luft schaffen, damit nicht jede weitere Variante wieder den ganzen Ordner liest
    const goal = variantLimits.totalBytes * 0.8;
    for (const x of files) {
      if (total <= goal) break;
      if (x.f === keep) continue;
      removeVariant(cacheDir, x.f);
      total -= x.size;
    }
  }
  totals.set(cacheDir, total);
}

async function render(media: MediaRecord, source: string, target: string, mime: string, p: Plan) {
  if (fs.existsSync(target)) return { file: target, mime };
  let img = sharp(source, { animated: false, limitInputPixels: MAX_PIXELS }).rotate();

  if (p.w && p.h && p.fit === 'cover' && media.width && media.height) {
    // Zuschnitt um den Fokuspunkt statt stur in der Mitte
    const scale = Math.max(p.w / media.width, p.h / media.height);
    const rw = Math.max(p.w, Math.ceil(media.width * scale));
    const rh = Math.max(p.h, Math.ceil(media.height * scale));
    const fx = media.focusX ?? 0.5;
    const fy = media.focusY ?? 0.5;
    const left = Math.min(Math.max(0, Math.round(fx * rw - p.w / 2)), rw - p.w);
    const top = Math.min(Math.max(0, Math.round(fy * rh - p.h / 2)), rh - p.h);
    img = img.resize(rw, rh).extract({ left, top, width: p.w, height: p.h });
  } else {
    img = img.resize({ width: p.w, height: p.h, fit: p.fit === 'contain' ? 'contain' : p.fit === 'inside' ? 'inside' : 'cover', withoutEnlargement: true });
  }

  if (p.format === 'webp') img = img.webp({ quality: p.q });
  // effort 2: AVIF ist sonst um ein Vielfaches langsamer als alle anderen Formate – bei kaum kleineren Dateien
  else if (p.format === 'avif') img = img.avif({ quality: p.q, effort: 2 });
  else if (p.format === 'jpeg') img = img.jpeg({ quality: p.q, mozjpeg: true });
  else if (p.format === 'png') img = img.png();
  // AVIF-Original ohne Formatwunsch: ebenso schnell kodieren (Standard wäre Aufwand 4)
  else if (!p.format && media.mime === 'image/avif') img = img.avif({ effort: 2 });

  const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await img.toFile(tmp);
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { file: target, mime };
}
