import { createHash, createPublicKey, timingSafeEqual, verify as verifySignature, type JsonWebKey } from 'node:crypto';
import { randomToken } from '../lib/crypto';

/**
 * Passkeys (WebAuthn) – bewusst nur der Teil, den Elysium CMS braucht: Passkeys ohne Herstellernachweis („attestation: none“),
 * immer mit Prüfung der Person am Gerät (Fingerabdruck, Gesicht, PIN). Damit ersetzt ein Passkey Passwort und Code.
 *
 * Geprüft wird bei jeder Anmeldung: Stammt die Antwort von genau dieser Adresse (origin), gehört sie zu genau dieser
 * Anfrage (challenge), wurde die Person geprüft – und passt die Signatur zum beim Anlegen hinterlegten Schlüssel.
 */
export class WebAuthnError extends Error {}
const fail = (message: string): never => {
  throw new WebAuthnError(message);
};

const fromB64u = (s: string) => Buffer.from(s, 'base64url');
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();

// ------------------------------------------------------------------ CBOR (nur was Authenticator-Daten enthalten)

type Cbor = number | string | Buffer | boolean | null | Cbor[] | Map<number | string, Cbor>;

function decodeCbor(buf: Buffer, start: number, depth = 0): { value: Cbor; end: number } {
  if (depth > 6) fail('CBOR zu tief verschachtelt');
  if (start >= buf.length) fail('CBOR endet zu früh');
  const first = buf[start]!;
  const major = first >> 5;
  const info = first & 31;
  let pos = start + 1;
  let arg = info;
  if (info >= 24) {
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : 0;
    // 8-Byte-Längen und offene Längen kommen in Schlüsseln nicht vor
    if (!size || pos + size > buf.length) fail('CBOR-Länge nicht unterstützt');
    arg = size === 1 ? buf[pos]! : size === 2 ? buf.readUInt16BE(pos) : buf.readUInt32BE(pos);
    pos += size;
  }
  switch (major) {
    case 0:
      return { value: arg, end: pos };
    case 1:
      return { value: -1 - arg, end: pos };
    case 2:
    case 3: {
      if (pos + arg > buf.length) fail('CBOR endet zu früh');
      const bytes = buf.subarray(pos, pos + arg);
      return { value: major === 2 ? Buffer.from(bytes) : bytes.toString('utf8'), end: pos + arg };
    }
    case 4: {
      if (arg > 64) fail('CBOR-Liste zu lang');
      const list: Cbor[] = [];
      for (let i = 0; i < arg; i++) {
        const item = decodeCbor(buf, pos, depth + 1);
        list.push(item.value);
        pos = item.end;
      }
      return { value: list, end: pos };
    }
    case 5: {
      if (arg > 64) fail('CBOR-Tabelle zu groß');
      const map = new Map<number | string, Cbor>();
      for (let i = 0; i < arg; i++) {
        const key = decodeCbor(buf, pos, depth + 1);
        if (typeof key.value !== 'number' && typeof key.value !== 'string') fail('CBOR-Schlüssel nicht unterstützt');
        const val = decodeCbor(buf, key.end, depth + 1);
        map.set(key.value as number | string, val.value);
        pos = val.end;
      }
      return { value: map, end: pos };
    }
    case 7:
      if (info === 20) return { value: false, end: pos };
      if (info === 21) return { value: true, end: pos };
      if (info === 22) return { value: null, end: pos };
  }
  return fail('CBOR-Typ nicht unterstützt');
}

// ------------------------------------------------------------------ Schlüssel

export const SUPPORTED_ALGORITHMS = [-7, -8, -257] as const; // ES256, EdDSA (Ed25519), RS256

const bytes = (v: Cbor | undefined, what: string): Buffer => (Buffer.isBuffer(v) ? v : fail(`Schlüssel unvollständig (${what})`));

/** Öffentlichen Schlüssel aus dem COSE-Format des Authenticators in JWK übersetzen – nur die drei üblichen Verfahren */
function coseToJwk(cose: Cbor): { jwk: JsonWebKey; alg: number } {
  if (!(cose instanceof Map)) return fail('Schlüssel fehlt');
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    const x = bytes(cose.get(-2), 'x');
    const y = bytes(cose.get(-3), 'y');
    if (x.length !== 32 || y.length !== 32) fail('Schlüssel hat die falsche Länge');
    return { alg, jwk: { kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') } };
  }
  if (kty === 1 && alg === -8 && cose.get(-1) === 6) {
    const x = bytes(cose.get(-2), 'x');
    if (x.length !== 32) fail('Schlüssel hat die falsche Länge');
    return { alg, jwk: { kty: 'OKP', crv: 'Ed25519', x: x.toString('base64url') } };
  }
  if (kty === 3 && alg === -257) {
    const n = bytes(cose.get(-1), 'n');
    const e = bytes(cose.get(-2), 'e');
    if (n.length < 256 || n.length > 1024) fail('RSA-Schlüssel zu kurz oder zu lang');
    return { alg, jwk: { kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') } };
  }
  return fail('Dieses Schlüsselverfahren wird nicht unterstützt');
}

function signatureValid(alg: number, jwk: JsonWebKey, data: Buffer, signature: Buffer): boolean {
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    // ES256: DER-kodierte Signatur (so liefert sie WebAuthn); RS256: PKCS#1 v1.5; Ed25519 rechnet den Hash selbst
    return verifySignature(alg === -8 ? null : 'sha256', data, key, signature);
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ Daten des Authenticators

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKED_UP = 0x10;
const FLAG_ATTESTED = 0x40;

interface AuthData {
  rpIdHash: Buffer;
  flags: number;
  counter: number;
  credentialId?: Buffer;
  key?: { jwk: JsonWebKey; alg: number };
}

function parseAuthData(buf: Buffer): AuthData {
  if (buf.length < 37) fail('Antwort des Geräts ist unvollständig');
  const data: AuthData = { rpIdHash: buf.subarray(0, 32), flags: buf[32]!, counter: buf.readUInt32BE(33) };
  if (data.flags & FLAG_ATTESTED) {
    if (buf.length < 55) fail('Antwort des Geräts ist unvollständig');
    const idLength = buf.readUInt16BE(53);
    if (idLength < 1 || idLength > 1023 || 55 + idLength >= buf.length) fail('Kennung des Passkeys ist ungültig');
    data.credentialId = Buffer.from(buf.subarray(55, 55 + idLength));
    data.key = coseToJwk(decodeCbor(buf, 55 + idLength).value);
  }
  return data;
}

export interface Expected {
  /** Die zuvor ausgegebene Aufgabe (base64url) */
  challenge: string;
  /** Genau die Adresse, unter der das Backend gerade läuft (Schema + Host + Port) */
  origin: string;
  /** Hostname daraus – daran ist der Passkey gebunden */
  rpId: string;
}

function checkClientData(raw: Buffer, type: 'webauthn.create' | 'webauthn.get', expected: Expected) {
  let data: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    data = JSON.parse(raw.toString('utf8'));
  } catch {
    return fail('Antwort des Browsers ist nicht lesbar');
  }
  if (!data || typeof data !== 'object' || data.type !== type) fail('Antwort passt nicht zu dieser Anfrage');
  const given = Buffer.from(String(data.challenge ?? ''));
  const wanted = Buffer.from(expected.challenge);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) fail('Antwort gehört nicht zu dieser Anfrage');
  if (data.origin !== expected.origin) fail('Antwort stammt von einer anderen Adresse');
  if (data.crossOrigin === true) fail('Antwort stammt aus einer eingebetteten fremden Seite');
}

function checkAuthData(data: AuthData, expected: Expected) {
  if (!timingSafeEqual(data.rpIdHash, sha256(expected.rpId))) fail('Passkey gehört zu einer anderen Adresse');
  if (!(data.flags & FLAG_USER_PRESENT)) fail('Das Gerät hat keine Bestätigung gemeldet');
  // Ohne Prüfung der Person (Fingerabdruck, Gesicht, PIN) wäre der Passkey nur „Besitz“ – er soll aber beide Faktoren ersetzen
  if (!(data.flags & FLAG_USER_VERIFIED)) fail('Das Gerät hat die Person nicht geprüft');
}

export interface RegisteredKey {
  credentialId: string;
  /** JWK als JSON */
  publicKey: string;
  alg: number;
  counter: number;
  /** In einem Konto gesichert (z. B. iCloud-Schlüsselbund, Google-Passwortmanager) */
  backedUp: boolean;
}

export function verifyRegistration(response: { clientDataJSON: string; attestationObject: string }, expected: Expected): RegisteredKey {
  checkClientData(fromB64u(response.clientDataJSON), 'webauthn.create', expected);
  const attestation = decodeCbor(fromB64u(response.attestationObject), 0).value;
  const authData = attestation instanceof Map ? attestation.get('authData') : null;
  if (!Buffer.isBuffer(authData)) return fail('Antwort des Geräts ist unvollständig');
  const data = parseAuthData(authData);
  checkAuthData(data, expected);
  if (!data.credentialId || !data.key) return fail('Das Gerät hat keinen Schlüssel geliefert');
  // Probe: Lässt sich der Schlüssel überhaupt laden? (sonst fiele das erst bei der ersten Anmeldung auf)
  try {
    createPublicKey({ key: data.key.jwk, format: 'jwk' });
  } catch {
    return fail('Der Schlüssel des Geräts ist ungültig');
  }
  return {
    credentialId: data.credentialId.toString('base64url'),
    publicKey: JSON.stringify(data.key.jwk),
    alg: data.key.alg,
    counter: data.counter,
    backedUp: !!(data.flags & FLAG_BACKED_UP),
  };
}

export function verifyAssertion(
  response: { clientDataJSON: string; authenticatorData: string; signature: string },
  expected: Expected,
  stored: { publicKey: string; alg: number; counter: number },
): { counter: number } {
  const clientData = fromB64u(response.clientDataJSON);
  checkClientData(clientData, 'webauthn.get', expected);
  const rawAuthData = fromB64u(response.authenticatorData);
  const data = parseAuthData(rawAuthData);
  checkAuthData(data, expected);
  let jwk: JsonWebKey;
  try {
    jwk = JSON.parse(stored.publicKey) as JsonWebKey;
  } catch {
    return fail('Hinterlegter Schlüssel ist nicht lesbar');
  }
  if (!signatureValid(stored.alg, jwk, Buffer.concat([rawAuthData, sha256(clientData)]), fromB64u(response.signature))) fail('Signatur stimmt nicht');
  // Zähler: Geräte mit Zähler zählen bei jeder Nutzung hoch – bleibt er stehen oder läuft zurück, gibt es eine Kopie.
  // Synchronisierte Passkeys melden immer 0; dort gibt es nichts zu prüfen.
  if ((data.counter > 0 || stored.counter > 0) && data.counter <= stored.counter) fail('Der Passkey wurde offenbar kopiert');
  return { counter: data.counter };
}

// ------------------------------------------------------------------ Ausgegebene Aufgaben

interface Pending {
  challenge: string;
  purpose: 'register' | 'login';
  userId: number | null;
  expires: number;
}

/** Jede Aufgabe gilt fünf Minuten und genau einmal */
export class ChallengeStore {
  private readonly pending = new Map<string, Pending>();
  constructor(
    private readonly ttlMs = 5 * 60_000,
    private readonly max = 5000,
  ) {}

  issue(purpose: Pending['purpose'], userId: number | null): { id: string; challenge: string } {
    const t = Date.now();
    if (this.pending.size >= this.max) for (const [id, p] of this.pending) if (p.expires < t) this.pending.delete(id);
    // Immer noch voll (jemand lässt sich massenhaft Aufgaben geben): die ältesten weichen
    while (this.pending.size >= this.max) this.pending.delete(this.pending.keys().next().value as string);
    const id = randomToken(18);
    const challenge = randomToken(32);
    this.pending.set(id, { challenge, purpose, userId, expires: t + this.ttlMs });
    return { id, challenge };
  }

  take(id: string, purpose: Pending['purpose'], userId: number | null): string | null {
    const entry = this.pending.get(id);
    if (!entry) return null;
    this.pending.delete(id);
    if (entry.expires < Date.now() || entry.purpose !== purpose || entry.userId !== userId) return null;
    return entry.challenge;
  }
}
