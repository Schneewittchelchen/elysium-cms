const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', Ä: 'ae', Ö: 'oe', Ü: 'ue' };

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugify(input: string): string {
  const slug = input
    .replace(/[äöüßÄÖÜ]/g, (c) => UMLAUTS[c] ?? c)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return slug || 'seite';
}

/**
 * E-Mail- und Telefon-Links so speichern, wie sie funktionieren – dieselben Regeln wie beim Verlassen des Eingabefelds
 * (admin/src/lib/links.ts), denn mit ⌘S verlässt man es nicht: kein doppeltes `mailto:`, keine „(0)“ nach der Ländervorwahl.
 */
export function tidyAddress(value: string): string {
  const url = value.trim();
  const kind = /^(mailto|tel):/i.exec(url)?.[1]?.toLowerCase();
  if (!kind) return url;
  const text = url.replace(/^(\s*(mailto|tel):)+/i, '').trim();
  if (kind === 'mailto') return `mailto:${text}`;
  const phone = text.replace(/[^\S\r\n]+/g, ' ').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\./g, ' ');
  return `tel:${phone.replace(/^(\+[\d ]+)\(0\)\s*/, '$1')}`;
}

/** Erlaubt nur unkritische URL-Schemata (kein javascript:, data: …). */
export function isSafeUrl(value: string): boolean {
  const url = value.trim();
  if (url.length === 0 || url.length > 2000) return false;
  if (url.includes('\\')) return false; // „/\\evil.com“ wird von Browsern wie „//evil.com“ behandelt
  if (/[\u0000-\u001f\u007f]/.test(url)) return false; // Steuerzeichen (auch Zeilenumbrüche) haben in URLs nichts verloren
  return /^(https?:\/\/[^\s]+|mailto:[^\s]+|tel:[+\d ()/-]+|\/(?!\/)[^\s]*|#[^\s]*)$/i.test(url);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
