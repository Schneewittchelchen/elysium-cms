/**
 * Standort aus Fotos entfernen. Handys und Bildprogramme schreiben die GPS-Koordinaten der Aufnahme in die Datei
 * (EXIF, oft zusätzlich XMP) – wer das Original herunterlädt, könnte sonst ablesen, wo es entstanden ist (z. B. die
 * Privatadresse).
 *
 * Geändert werden nur die Bytes der Standortangaben: Das Bild wird nicht neu kodiert (kein Qualitätsverlust, Animationen
 * bleiben erhalten), und alle anderen Angaben – vor allem die Ausrichtung – bleiben erhalten.
 *
 *  - JPEG: EXIF (APP1) und XMP (APP1, auch „Extended XMP“)
 *  - PNG: eXIf-Abschnitt und XMP (tEXt/zTXt/iTXt, auch gepackt); EXIF als Text („Raw profile type exif“) fällt ganz weg
 *  - WebP: EXIF- und XMP-Abschnitt
 *  - AVIF: Exif- und XMP-Eintrag
 *
 * Nebenbei wird die Ausrichtung gelesen: Hochkant fotografierte Bilder liegen oft quer in der Datei und tragen nur
 * den Vermerk „beim Anzeigen drehen“ – Breite und Höhe müssen dann getauscht werden.
 *
 * Schutz vor präparierten Dateien: Die Datei wird höchstens einmal kopiert, Entpacken ist insgesamt begrenzt, und
 * die ganze Arbeit hat ein Budget, das mit der Dateigröße wächst. Ist es aufgebraucht (Verweise im Kreis, Tausende
 * leere Einträge …), wirft `stripLocation` einen `ImageTooComplexError` – die Datei wird dann nicht angenommen,
 * denn ungeprüft könnte sie einen Standort enthalten.
 */
import zlib from 'node:zlib';

/** Die Datei ist so ungewöhnlich aufgebaut, dass sie sich nicht in vertretbarer Zeit prüfen lässt */
export class ImageTooComplexError extends Error {
  constructor() {
    super('Das Bild ist ungewöhnlich aufgebaut und ließ sich nicht prüfen. Bitte speichere es in einem Bildprogramm neu und lade es dann hoch.');
  }
}

/** Verbleibende Arbeit (grob: gelesene Bytes bzw. Einträge) für den laufenden Aufruf von `stripLocation` */
let budget = 0;
function spend(units: number) {
  budget -= units;
  if (budget < 0) throw new ImageTooComplexError();
}

/** Höchstens eine Kopie der Datei – und zurückgegeben wird sie nur, wenn darin wirklich etwas entfernt wurde */
function lazyCopy(input: Buffer) {
  let copy: Buffer | null = null;
  let changed = false;
  return {
    get: () => (copy ??= Buffer.from(input)),
    mark(hit: boolean) {
      if (hit) changed = true;
    },
    result: () => (changed && copy ? copy : input),
  };
}

/** Bytes je Wert, nach EXIF-Datentyp (1 = BYTE … 12 = DOUBLE) */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const GPS_POINTER = 0x8825;
const ORIENTATION = 0x0112;

/** Leser für einen EXIF-Abschnitt (TIFF-Aufbau ab `tiff`, gültig bis `end`); null = kein gültiger Abschnitt */
function tiffReader(b: Buffer, tiff: number, end: number) {
  if (tiff < 0 || tiff + 8 > end || end > b.length) return null;
  const order = b.toString('latin1', tiff, tiff + 2);
  if (order !== 'II' && order !== 'MM') return null;
  const le = order === 'II';
  const inside = (offset: number, length: number) => offset >= tiff && offset + length <= end;
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  if (u16(tiff + 2) !== 42) return null;
  const ifd0 = tiff + u32(tiff + 4);
  if (!inside(ifd0, 2)) return null;
  return { le, inside, u16, u32, ifd0 };
}

/** Leert den GPS-Block in einem EXIF-Abschnitt. true = es gab einen. */
function wipeGps(b: Buffer, tiff: number, end: number): boolean {
  const r = tiffReader(b, tiff, end);
  if (!r) return false;
  const { le, inside, u16, u32, ifd0 } = r;
  const entries = u16(ifd0);
  for (let i = 0; i < entries; i++) {
    const entry = ifd0 + 2 + i * 12;
    if (!inside(entry, 12)) return false;
    spend(12);
    if (u16(entry) !== GPS_POINTER) continue;
    const gps = tiff + u32(entry + 8);
    if (!inside(gps, 2)) return false;
    const count = u16(gps);
    if (count === 0) return false; // schon leer – nichts zu tun
    for (let j = 0; j < count; j++) {
      const e = gps + 2 + j * 12;
      if (!inside(e, 12)) break;
      spend(12);
      const size = (TYPE_SIZE[u16(e + 2)] ?? 0) * u32(e + 4);
      // Werte über 4 Bytes (die Koordinaten selbst) liegen an anderer Stelle – auch dort überschreiben
      if (size > 4) {
        const at = tiff + u32(e + 8);
        if (inside(at, size)) {
          spend(size);
          b.fill(0, at, at + size);
        }
      }
      b.fill(0, e, e + 12);
    }
    // Ein GPS-Block ohne Einträge: für jedes Programm „kein Standort“
    if (le) b.writeUInt16LE(0, gps);
    else b.writeUInt16BE(0, gps);
    return true;
  }
  return false;
}

/** Ausrichtung laut EXIF (1–8; 1 = wie gespeichert) */
function readOrientation(b: Buffer, tiff: number, end: number): number {
  const r = tiffReader(b, tiff, end);
  if (!r) return 1;
  const entries = r.u16(r.ifd0);
  for (let i = 0; i < entries; i++) {
    const entry = r.ifd0 + 2 + i * 12;
    if (!r.inside(entry, 12)) return 1;
    spend(12);
    if (r.u16(entry) !== ORIENTATION) continue;
    const value = r.u16(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/**
 * Standort-Eigenschaften in einem XMP-Paket mit Leerzeichen überschreiben – gleiche Länge, das XML bleibt gültig.
 * Erfasst alle GPS-Angaben (exif:GPSLatitude, Drohnen: drone-dji:GpsLatitude …), die IPTC-Ortsangaben
 * (LocationCreated/LocationShown) und Ort/Land aus Photoshop/IPTC. true = es wurde etwas entfernt.
 */
const XMP_NAME = String.raw`(?:[A-Za-z][\w.-]*:(?:[Gg][Pp][Ss]\w*|Location\w*)|(?:photoshop|Iptc4xmpCore|Iptc4xmpExt):(?:City|State|Country|CountryCode|CountryName|ProvinceState|Sublocation|WorldRegion))`;
// als Attribut: exif:GPSLatitude="51,13.7N" – als Element: <exif:GPSLatitude>…</exif:GPSLatitude> bzw. <… />
const XMP_ATTRIBUTE = new RegExp(String.raw`\s${XMP_NAME}\s*=\s*(["'])`, 'g');
const XMP_ELEMENT = new RegExp(String.raw`<(${XMP_NAME})(?=[\s/>])`, 'g');
function wipeXmp(b: Buffer, start: number, end: number): boolean {
  if (start < 0 || end > b.length || start >= end) return false;
  spend(end - start);
  // latin1: ein Zeichen je Byte – die Fundstellen sind direkt Byte-Positionen
  const text = b.toString('latin1', start, end);
  let hit = false;
  const blank = (from: number, to: number) => {
    b.fill(0x20, start + from, start + to);
    hit = true;
  };
  // Von Fundstelle zu Fundstelle, jeweils hinter dem Ende weiter: Die Laufzeit wächst nur mit der Länge des Pakets.
  // Fehlt ein Ende (kaputtes XML), wird der Rest geleert – lieber zu viel als einen Standort übersehen.
  XMP_ATTRIBUTE.lastIndex = 0;
  for (let m = XMP_ATTRIBUTE.exec(text); m; m = XMP_ATTRIBUTE.exec(text)) {
    const close = text.indexOf(m[1]!, m.index + m[0].length);
    if (close < 0) {
      blank(m.index, text.length);
      return true;
    }
    blank(m.index, close + 1);
    XMP_ATTRIBUTE.lastIndex = close + 1;
  }
  XMP_ELEMENT.lastIndex = 0;
  for (let m = XMP_ELEMENT.exec(text); m; m = XMP_ELEMENT.exec(text)) {
    const tagEnd = text.indexOf('>', m.index);
    if (tagEnd < 0) {
      blank(m.index, text.length);
      return true;
    }
    let stop = tagEnd + 1;
    if (text[tagEnd - 1] !== '/') {
      const close = text.indexOf(`</${m[1]}`, tagEnd);
      const closeEnd = close < 0 ? -1 : text.indexOf('>', close);
      if (closeEnd < 0) {
        blank(m.index, text.length);
        return true;
      }
      stop = closeEnd + 1;
    }
    blank(m.index, stop);
    XMP_ELEMENT.lastIndex = stop;
  }
  return hit;
}

// ---------------------------------------------------------------- JPEG

const XMP_JPEG = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_JPEG_EXT = 'http://ns.adobe.com/xmp/extension/\0';

function scrubJpeg(input: Buffer): Scrubbed {
  const out = lazyCopy(input);
  let orientation = 1;
  let seenExif = false;
  let pos = 2;
  while (pos + 4 <= input.length && input[pos] === 0xff) {
    const marker = input[pos + 1]!;
    if (marker === 0xda || marker === 0xd9) break; // ab hier Bilddaten
    const length = input.readUInt16BE(pos + 2);
    if (length < 2 || pos + 2 + length > input.length) break;
    const end = pos + 2 + length;
    spend(4);
    if (marker === 0xe1 && length >= 16 && input.toString('latin1', pos + 4, pos + 10) === 'Exif\0\0') {
      if (!seenExif) orientation = readOrientation(input, pos + 10, end);
      seenExif = true;
      out.mark(wipeGps(out.get(), pos + 10, end));
    } else if (marker === 0xe1) {
      for (const ns of [XMP_JPEG, XMP_JPEG_EXT]) {
        if (length < ns.length + 2 || input.toString('latin1', pos + 4, pos + 4 + ns.length) !== ns) continue;
        out.mark(wipeXmp(out.get(), pos + 4 + ns.length, end));
      }
    }
    pos = end;
  }
  return { buf: out.result(), orientation };
}

// ---------------------------------------------------------------- PNG

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(b: Buffer, start: number, end: number): number {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}
/** Größte entpackte XMP-Menge je Block und für alle Blöcke einer Datei zusammen (Schutz vor gepackten Riesenblöcken) */
const MAX_XMP_BYTES = 4 * 1024 * 1024;
const MAX_XMP_BYTES_TOTAL = 8 * 1024 * 1024;

function scrubPng(input: Buffer): Scrubbed {
  const parts: Buffer[] = [input.subarray(0, 8)];
  let changed = false;
  let orientation = 1;
  let inflated = 0;
  let pos = 8;
  while (pos + 12 <= input.length) {
    spend(12);
    const length = input.readUInt32BE(pos);
    const type = input.toString('latin1', pos + 4, pos + 8);
    const end = pos + 12 + length;
    if (end > input.length) break;
    const dataStart = pos + 8;
    const dataEnd = pos + 8 + length;
    let chunk = input.subarray(pos, end);
    if (type === 'eXIf') {
      orientation = readOrientation(input, dataStart, dataEnd);
      spend(length);
      const copy = Buffer.from(chunk);
      if (wipeGps(copy, 8, 8 + length)) {
        copy.writeUInt32BE(crc32(copy, 4, 8 + length), 8 + length);
        chunk = copy;
        changed = true;
      }
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const zero = input.indexOf(0, dataStart);
      const keyword = zero > dataStart && zero < dataEnd ? input.toString('latin1', dataStart, zero) : '';
      if (/^Raw profile type (exif|app1|xmp)$/i.test(keyword)) {
        // EXIF/XMP als Hex-Text (ImageMagick): Browser lesen das nicht – fällt samt Standort weg
        changed = true;
        pos = end;
        continue;
      }
      if (keyword === 'XML:com.adobe.xmp') {
        // Wo beginnt der Text, und ist er gepackt? tEXt: gleich nach dem Stichwort; zTXt: nach der Packmethode;
        // iTXt: nach Pack-Kennzeichen, Packmethode, Sprache und übersetztem Stichwort
        let textStart = -1;
        let compressed = false;
        if (type === 'tEXt') textStart = zero + 1;
        else if (type === 'zTXt') [textStart, compressed] = [zero + 2, true];
        else if (zero + 3 <= dataEnd) {
          compressed = input[zero + 1] === 1;
          const lang = input.indexOf(0, zero + 3);
          const label = lang >= 0 && lang < dataEnd ? input.indexOf(0, lang + 1) : -1;
          if (label >= 0 && label < dataEnd) textStart = label + 1;
        }
        if (textStart > dataStart && textStart <= dataEnd) {
          if (!compressed) {
            spend(length);
            const copy = Buffer.from(chunk);
            if (wipeXmp(copy, textStart - pos, 8 + length)) {
              copy.writeUInt32BE(crc32(copy, 4, 8 + length), 8 + length);
              chunk = copy;
              changed = true;
            }
          } else {
            let xmp: Buffer | null = null;
            const room = Math.min(MAX_XMP_BYTES, MAX_XMP_BYTES_TOTAL - inflated);
            try {
              spend(length);
              xmp = room > 0 ? zlib.inflateSync(input.subarray(textStart, dataEnd), { maxOutputLength: room }) : null;
            } catch (err) {
              if (err instanceof ImageTooComplexError) throw err;
              xmp = null;
            }
            if (xmp) {
              inflated += xmp.length;
              // Das Durchsuchen des Entpackten ist schon über MAX_XMP_BYTES_TOTAL begrenzt – nicht doppelt anrechnen
              budget += xmp.length;
            }
            if (!xmp) {
              // Nicht lesbar (oder schon zu viel entpackt): lieber weglassen, als einen Standort darin zu übersehen
              changed = true;
              pos = end;
              continue;
            }
            if (wipeXmp(xmp, 0, xmp.length)) {
              chunk = pngChunk(type, Buffer.concat([input.subarray(dataStart, textStart), zlib.deflateSync(xmp)]));
              changed = true;
            }
          }
        }
      }
    }
    parts.push(chunk);
    pos = end;
    if (type === 'IEND') break;
  }
  // Hinter IEND (oder ein unvollständiger Rest) bleibt unverändert
  if (pos < input.length) parts.push(input.subarray(pos));
  return { buf: changed ? Buffer.concat(parts) : input, orientation };
}

// ---------------------------------------------------------------- WebP

function scrubWebp(input: Buffer): Scrubbed {
  const out = lazyCopy(input);
  let orientation = 1;
  let pos = 12;
  while (pos + 8 <= input.length) {
    spend(8);
    const type = input.toString('latin1', pos, pos + 4);
    const length = input.readUInt32LE(pos + 4);
    const start = pos + 8;
    const end = start + length;
    if (end > input.length) break;
    if (type === 'EXIF') {
      // manche Programme setzen „Exif\0\0“ davor
      const tiff = input.toString('latin1', start, start + 6) === 'Exif\0\0' ? start + 6 : start;
      orientation = readOrientation(input, tiff, end);
      out.mark(wipeGps(out.get(), tiff, end));
    } else if (type === 'XMP ') {
      out.mark(wipeXmp(out.get(), start, end));
    }
    pos = end + (length & 1);
  }
  return { buf: out.result(), orientation };
}

// ---------------------------------------------------------------- AVIF (ISO-Boxen)

interface Box {
  type: string;
  start: number;
  /** Beginn des Inhalts (nach Kopf) */
  body: number;
  end: number;
}
const MAX_BOXES = 10_000;
function boxes(b: Buffer, start: number, end: number): Box[] {
  const out: Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    // Kein echtes Bild hat so viele. Still aufzuhören hieße: Der Rest ginge ungeprüft weiter
    if (out.length >= MAX_BOXES) throw new ImageTooComplexError();
    let size = b.readUInt32BE(pos);
    let body = pos + 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(b.readBigUInt64BE(pos + 8));
      body = pos + 16;
    } else if (size === 0) size = end - pos;
    if (size < body - pos || pos + size > end) break;
    spend(8);
    out.push({ type: b.toString('latin1', pos + 4, pos + 8), start: pos, body, end: pos + size });
    pos += size;
  }
  return out;
}
function readUInt(b: Buffer, at: number, size: number): number {
  if (size === 0) return 0;
  if (size === 2) return b.readUInt16BE(at);
  if (size === 4) return b.readUInt32BE(at);
  if (size === 8) return Number(b.readBigUInt64BE(at));
  throw new RangeError('size');
}

/**
 * Gespeicherte Maße eines AVIF (erste „ispe“-Angabe), null = keine gefunden. Selbst gelesen, weil `image-size` für jede
 * dieser Angaben den Rest der Datei absucht: Ein kleines Bild mit Tausenden davon hielte den ganzen Server an.
 */
export function avifSize(input: Buffer): { width: number; height: number } | null {
  budget = BUDGET_BASE + BUDGET_PER_BYTE * input.length;
  const inside = (list: Box[], type: string, skip = 0) => {
    const box = list.find((x) => x.type === type);
    return box ? boxes(input, box.body + skip, box.end) : [];
  };
  const ispe = inside(inside(inside(boxes(input, 0, input.length), 'meta', 4), 'iprp'), 'ipco').find((x) => x.type === 'ispe');
  if (!ispe || ispe.end - ispe.body < 12) return null;
  return { width: input.readUInt32BE(ispe.body + 4), height: input.readUInt32BE(ispe.body + 8) };
}

/** Mehr Ausdehnungen (Teilstücke) zusammen hat kein echtes AVIF */
const MAX_EXTENTS = 10_000;

function scrubAvif(input: Buffer): Scrubbed {
  const out = lazyCopy(input);
  let orientation = 1;
  let located = false;
  try {
    const meta = boxes(input, 0, input.length).find((x) => x.type === 'meta');
    if (!meta) return { buf: input, orientation };
    const inner = boxes(input, meta.body + 4, meta.end); // meta ist eine „FullBox“: 4 Bytes Version/Flags
    // Welche Einträge sind EXIF bzw. XMP?
    const exifItems = new Set<number>();
    const xmpItems = new Set<number>();
    const iinf = inner.find((x) => x.type === 'iinf');
    if (iinf) {
      const v = input[iinf.body]!;
      const first = iinf.body + 4 + (v === 0 ? 2 : 4);
      for (const infe of boxes(input, first, iinf.end)) {
        if (infe.type !== 'infe') continue;
        const iv = input[infe.body]!;
        if (iv < 2) continue;
        let at = infe.body + 4;
        const id = iv === 2 ? input.readUInt16BE(at) : input.readUInt32BE(at);
        at += (iv === 2 ? 2 : 4) + 2;
        const itemType = input.toString('latin1', at, at + 4);
        at += 4;
        if (itemType === 'Exif') exifItems.add(id);
        else if (itemType === 'mime') {
          const nameEnd = input.indexOf(0, at);
          const typeEnd = nameEnd >= 0 && nameEnd < infe.end ? input.indexOf(0, nameEnd + 1) : -1;
          if (typeEnd > nameEnd && typeEnd <= infe.end && input.toString('latin1', nameEnd + 1, typeEnd) === 'application/rdf+xml') xmpItems.add(id);
        }
      }
    }
    // Drehung des Bildes („irot“: Vielfache von 90° gegen den Uhrzeigersinn) – AVIF dreht so, nicht per EXIF
    const iprp = inner.find((x) => x.type === 'iprp');
    const ipco = iprp ? boxes(input, iprp.body, iprp.end).find((x) => x.type === 'ipco') : undefined;
    const irot = ipco ? boxes(input, ipco.body, ipco.end).find((x) => x.type === 'irot') : undefined;
    if (irot && irot.body < irot.end) orientation = (input[irot.body]! & 3) % 2 === 1 ? 6 : 1;

    if (!exifItems.size && !xmpItems.size) return { buf: input, orientation };
    located = true;
    const iloc = inner.find((x) => x.type === 'iloc');
    if (!iloc) return { buf: input, orientation };
    const idat = inner.find((x) => x.type === 'idat');
    const v = input[iloc.body]!;
    let at = iloc.body + 4;
    const offsetSize = input[at]! >> 4;
    const lengthSize = input[at]! & 15;
    const baseSize = input[at + 1]! >> 4;
    const indexSize = v === 1 || v === 2 ? input[at + 1]! & 15 : 0;
    at += 2;
    const count = v < 2 ? input.readUInt16BE(at) : input.readUInt32BE(at);
    at += v < 2 ? 2 : 4;
    // Länge eines Eintrags ohne seine Ausdehnungen, und einer Ausdehnung
    const head = (v < 2 ? 2 : 4) + (v === 1 || v === 2 ? 2 : 0) + 2 + baseSize + 2;
    const extentSize = indexSize + offsetSize + lengthSize;
    let total = 0;
    const seen = new Set<string>();
    for (let i = 0; i < count && at + head <= iloc.end; i++) {
      spend(head);
      const id = v < 2 ? input.readUInt16BE(at) : input.readUInt32BE(at);
      at += v < 2 ? 2 : 4;
      let method = 0;
      if (v === 1 || v === 2) {
        method = input.readUInt16BE(at) & 15;
        at += 2;
      }
      at += 2; // data_reference_index
      const base = readUInt(input, at, baseSize);
      at += baseSize;
      // Ohne Größenfelder belegt eine Ausdehnung keine Bytes – mehr als eine ergibt dann keinen Sinn
      const extents = extentSize === 0 ? Math.min(1, input.readUInt16BE(at)) : input.readUInt16BE(at);
      at += 2;
      for (let e = 0; e < extents && at + extentSize <= iloc.end; e++) {
        if (++total > MAX_EXTENTS) throw new ImageTooComplexError();
        spend(1 + extentSize);
        at += indexSize;
        const offset = readUInt(input, at, offsetSize);
        at += offsetSize;
        const length = readUInt(input, at, lengthSize);
        at += lengthSize;
        if (!exifItems.has(id) && !xmpItems.has(id)) continue;
        // Methode 0: Lage in der Datei, 1: im idat-Kasten
        const origin = method === 0 ? 0 : method === 1 && idat ? idat.body : -1;
        if (origin < 0) continue;
        const start = origin + base + offset;
        const end = length ? start + length : method === 0 ? input.length : idat!.end;
        if (start < 0 || end > input.length || start >= end) continue;
        // Derselbe Bereich nur einmal
        if (seen.has(`${start}:${end}`)) continue;
        seen.add(`${start}:${end}`);
        if (exifItems.has(id)) {
          // 4 Bytes: Abstand bis zum TIFF-Kopf
          if (start + 4 > end) continue;
          const copy = out.get();
          out.mark(wipeGps(copy, start + 4 + copy.readUInt32BE(start), end));
        } else out.mark(wipeXmp(out.get(), start, end));
      }
    }
  } catch (err) {
    if (err instanceof ImageTooComplexError) throw err;
    // Unvollständige Kästen. Gibt es EXIF/XMP, lässt sich nicht sagen, ob ein Standort übersehen wurde
    if (located) throw new ImageTooComplexError();
  }
  return { buf: out.result(), orientation };
}

// ----------------------------------------------------------------

export interface Scrubbed {
  /** Datei ohne Standortangaben (dasselbe Buffer-Objekt, wenn keine enthalten waren) */
  buf: Buffer;
  /** Ausrichtung beim Anzeigen (EXIF-Werte 1–8; 5–8 = um 90° gedreht, Breite und Höhe tauschen) */
  orientation: number;
}

/** Arbeit je Byte der Datei, plus ein fester Sockel – reicht für echte Bilder (Metadaten sind kleiner als die Datei) */
const BUDGET_PER_BYTE = 2;
const BUDGET_BASE = 4 * 1024 * 1024;

/**
 * Bild ohne Standortangaben – andere Dateien und Bilder ohne Standort kommen unverändert zurück.
 * Wirft `ImageTooComplexError`, wenn sich die Datei nicht in vertretbarer Zeit prüfen lässt.
 */
export function stripLocation(input: Buffer): Scrubbed {
  budget = BUDGET_BASE + BUDGET_PER_BYTE * input.length;
  if (input.length >= 4 && input[0] === 0xff && input[1] === 0xd8) return scrubJpeg(input);
  if (input.length >= 8 && input.readUInt32BE(0) === 0x89504e47 && input.readUInt32BE(4) === 0x0d0a1a0a) return scrubPng(input);
  if (input.length >= 12 && input.toString('latin1', 0, 4) === 'RIFF' && input.toString('latin1', 8, 12) === 'WEBP') return scrubWebp(input);
  if (input.length >= 12 && input.toString('latin1', 4, 12) === 'ftypavif') return scrubAvif(input);
  return { buf: input, orientation: 1 };
}

/** Ist das Bild beim Anzeigen um 90° gedreht (Breite und Höhe vertauscht)? */
export const swapsSides = (orientation: number) => orientation >= 5 && orientation <= 8;
