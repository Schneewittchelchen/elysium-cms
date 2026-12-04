import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256 } from '../lib/crypto';
import { parseJson, type DB } from '../db/connection';

/**
 * Zweiter Faktor per Authenticator-App (TOTP nach RFC 6238: SHA-1, 6 Ziffern, 30 Sekunden – das, was alle Apps
 * verstehen) und Wiederherstellungscodes für den Fall, dass das Gerät weg ist.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase().replace(/[\s=-]/g, '')) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Kein gültiges Base32');
    value = ((value << 5) | idx) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => base32Encode(randomBytes(20));

export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const totpStep = (at = Date.now()) => Math.floor(at / 1000 / STEP_SECONDS);

/**
 * Prüft einen Code gegen den aktuellen Zeitschritt und je einen davor und danach (Uhren gehen selten genau gleich).
 * Liefert den getroffenen Zeitschritt – jeder Schritt gilt nur einmal (`lastStep`), ein mitgelesener Code lässt sich
 * also nicht ein zweites Mal verwenden.
 */
export function verifyTotp(secret: string, code: string, lastStep: number | null, at = Date.now()): number | null {
  const clean = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const current = totpStep(at);
  let hit: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    const matches = timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(clean));
    if (matches && (lastStep === null || step > lastStep)) hit ??= step;
  }
  return hit;
}

/** Adresse für den QR-Code der Authenticator-App */
export function otpauthUri(secret: string, account: string, issuer: string): string {
  const clean = (v: string) => v.replace(/:/g, ' ').trim();
  return `otpauth://totp/${encodeURIComponent(`${clean(issuer)}:${clean(account)}`)}?secret=${secret}&issuer=${encodeURIComponent(clean(issuer))}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}

/** Zehn Zeichen (50 Bit Zufall), zum Abschreiben in zwei Fünfergruppen */
export function newRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const raw = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

const normalizeRecovery = (code: string) => code.toLowerCase().replace(/[^a-z2-7]/g, '');
/** Gespeichert wird nur der Hash – wer die Datenbank liest, hat damit keine gültigen Codes */
export const hashRecoveryCode = (code: string) => sha256(`elysium-recovery:${normalizeRecovery(code)}`);
export const looksLikeRecoveryCode = (code: string) => normalizeRecovery(code).length === 10 && !/^\d{6}$/.test(code.replace(/\s/g, ''));

/**
 * Code aus der App oder Wiederherstellungscode einlösen. Läuft in einer Transaktion – zwei gleichzeitige Anfragen
 * können denselben Code nicht beide verwenden.
 */
export function useSecondFactor(db: DB, userId: number, code: string): { kind: 'totp' | 'recovery'; recoveryLeft: number } | null {
  return db.transaction(() => {
    const row = db.prepare('SELECT totp_secret, totp_last_step, recovery_codes FROM users WHERE id = ? AND totp_enabled_at IS NOT NULL').get(userId) as
      | { totp_secret: string | null; totp_last_step: number | null; recovery_codes: string }
      | undefined;
    if (!row?.totp_secret) return null;
    const codes = parseJson<string[]>(row.recovery_codes, []);
    const step = verifyTotp(row.totp_secret, code, row.totp_last_step);
    if (step !== null) {
      db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, userId);
      return { kind: 'totp' as const, recoveryLeft: codes.length };
    }
    if (!looksLikeRecoveryCode(code)) return null;
    const hash = hashRecoveryCode(code);
    if (!codes.includes(hash)) return null;
    const rest = codes.filter((c) => c !== hash);
    db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(rest), userId);
    return { kind: 'recovery' as const, recoveryLeft: rest.length };
  })();
}
