/**
 * Standort aus Fotos entfernen. Handys schreiben die GPS-Koordinaten der Aufnahme in die Datei (EXIF) – wer das
 * Original herunterlädt, könnte sonst ablesen, wo es entstanden ist (z. B. die Privatadresse).
 *
 * Geändert werden nur die Bytes des GPS-Blocks: Das Bild wird nicht neu kodiert (kein Qualitätsverlust), und alle
 * anderen Angaben – vor allem die Ausrichtung – bleiben erhalten.
 */

/** Bytes je Wert, nach EXIF-Datentyp (1 = BYTE … 12 = DOUBLE) */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const GPS_POINTER = 0x8825;

/** Leert den GPS-Block in einem EXIF-Abschnitt (TIFF-Aufbau ab `tiff`, gültig bis `end`). true = es gab einen. */
function wipeGps(b: Buffer, tiff: number, end: number): boolean {
  const order = b.toString('latin1', tiff, tiff + 2);
  if (order !== 'II' && order !== 'MM') return false;
  const le = order === 'II';
  const inside = (offset: number, length: number) => offset >= tiff && offset + length <= end;
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  if (!inside(tiff, 8) || u16(tiff + 2) !== 42) return false;
  const ifd0 = tiff + u32(tiff + 4);
  if (!inside(ifd0, 2)) return false;
  const entries = u16(ifd0);
  for (let i = 0; i < entries; i++) {
    const entry = ifd0 + 2 + i * 12;
    if (!inside(entry, 12)) return false;
    if (u16(entry) !== GPS_POINTER) continue;
    const gps = tiff + u32(entry + 8);
    if (!inside(gps, 2)) return false;
    const count = u16(gps);
    for (let j = 0; j < count; j++) {
      const e = gps + 2 + j * 12;
      if (!inside(e, 12)) break;
      const size = (TYPE_SIZE[u16(e + 2)] ?? 0) * u32(e + 4);
      // Werte über 4 Bytes (die Koordinaten selbst) liegen an anderer Stelle – auch dort überschreiben
      if (size > 4) {
        const at = tiff + u32(e + 8);
        if (inside(at, size)) b.fill(0, at, at + size);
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

/** JPEG ohne Standortangaben (unverändert zurück, wenn keine enthalten sind oder es kein JPEG ist) */
export function stripGps(input: Buffer): Buffer {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return input;
  let out: Buffer | null = null;
  let pos = 2;
  while (pos + 4 <= input.length && input[pos] === 0xff) {
    const marker = input[pos + 1]!;
    if (marker === 0xda || marker === 0xd9) break; // ab hier Bilddaten
    const length = input.readUInt16BE(pos + 2);
    if (length < 2 || pos + 2 + length > input.length) break;
    if (marker === 0xe1 && length >= 16 && input.toString('latin1', pos + 4, pos + 10) === 'Exif\0\0') {
      const copy: Buffer = out ?? Buffer.from(input);
      if (wipeGps(copy, pos + 10, pos + 2 + length)) out = copy;
    }
    pos += 2 + length;
  }
  return out ?? input;
}
