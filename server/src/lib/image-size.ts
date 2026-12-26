import { imageSize } from 'image-size';
import { avifSize } from './exif';

/** So weit wird in einem JPEG mit ungewöhnlichem Aufbau nach den Maßen gesucht (die Bibliothek geht Byte für Byte vor) */
const JPEG_SEARCH = 1024 * 1024;

/** Maße eines JPEG: von Abschnitt zu Abschnitt springen, bis der mit den Maßen kommt */
function jpegSize(b: Buffer): { width: number; height: number } | null {
  let pos = 2;
  while (pos + 9 <= b.length && b[pos] === 0xff) {
    const marker = b[pos + 1]!;
    if (marker === 0xff) {
      pos++; // Füllbyte
      continue;
    }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) return { height: b.readUInt16BE(pos + 5), width: b.readUInt16BE(pos + 7) };
    if (marker === 0xda || marker === 0xd9) return null;
    const length = b.readUInt16BE(pos + 2);
    if (length < 2) return null;
    pos += 2 + length;
  }
  return null;
}

/**
 * Breite und Höhe, wie sie in der Datei stehen (ohne Drehung). Läuft im Hauptthread – die Arbeit wächst deshalb höchstens
 * mit der Dateigröße, auch bei präparierten Dateien. Wirft, wenn sich das Bild nicht lesen lässt.
 */
export function readImageSize(buf: Buffer): { width?: number; height?: number } {
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    const size = avifSize(buf);
    if (!size) throw new TypeError('Keine Maße gefunden');
    return size;
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) return jpegSize(buf) ?? imageSize(buf.subarray(0, JPEG_SEARCH));
  return imageSize(buf);
}
