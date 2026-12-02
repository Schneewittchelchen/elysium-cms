import sharp from 'sharp';

/**
 * Beispielbilder: Die KI zeichnet eine Illustration als SVG, hier wird daraus eine gewöhnliche Bilddatei (WebP).
 * SVG selbst kommt nie in die Medienverwaltung – es könnte Skripte oder Verweise auf fremde Dateien enthalten.
 * Deshalb wird es vor dem Umrechnen geprüft und alles Verdächtige abgelehnt.
 */

export const FORMATS = { quer: [1600, 900], quadrat: [1200, 1200], hoch: [900, 1200] } as const;
export type ImageFormat = keyof typeof FORMATS;
export const isFormat = (v: unknown): v is ImageFormat => typeof v === 'string' && Object.hasOwn(FORMATS, v);

const MAX_SVG_CHARS = 150_000;
const FORBIDDEN = /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<script|<foreignObject|<image\b|<iframe|<embed|<object|@import|javascript:/i;

/** Gibt den Grund zurück, warum ein SVG nicht angenommen wird – oder null, wenn es in Ordnung ist */
export function checkSvg(svg: string): string | null {
  const s = svg.trim();
  if (s.length > MAX_SVG_CHARS) return 'Die Zeichnung ist zu groß.';
  if (!/^(<\?xml[^>]*\?>\s*)?<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s)) return 'Kein vollständiges SVG (muss mit <svg beginnen und mit </svg> enden).';
  if (FORBIDDEN.test(s)) return 'Das SVG enthält nicht erlaubte Bestandteile (Skripte, eingebettete Bilder oder Dokumenttyp-Angaben).';
  // Verweise sind nur innerhalb der Zeichnung erlaubt (href="#verlauf", url(#verlauf)) – nichts wird von außen geladen
  if (/(?:xlink:)?href\s*=\s*["']\s*(?!#)/i.test(s) || /url\(\s*["']?\s*(?!#)/i.test(s)) return 'Das SVG verweist auf Dateien außerhalb der Zeichnung.';
  return null;
}

/** Rechnet ein geprüftes SVG in ein WebP im gewünschten Format um */
export async function renderSvg(svg: string, format: ImageFormat): Promise<Buffer> {
  const [width, height] = FORMATS[format];
  return sharp(Buffer.from(svg.trim(), 'utf8'), { limitInputPixels: 40_000_000 })
    .resize(width, height, { fit: 'cover' })
    .flatten({ background: '#ffffff' })
    .webp({ quality: 88 })
    .timeout({ seconds: 20 })
    .toBuffer();
}
