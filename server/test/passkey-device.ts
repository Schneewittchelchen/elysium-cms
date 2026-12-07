import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

/** Passkeys in Tests: ein Authenticator in Software (wie ein Gerät, das Schlüssel erzeugt und Aufgaben signiert) */

/** Adresse, unter der das Backend in Tests aufgerufen wird */
export const ORIGIN = 'http://localhost:4000';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();
const head = (major: number, n: number) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
type Enc = number | string | Buffer | Map<number | string, Enc>;
const cbor = (v: Enc): Buffer =>
  typeof v === 'number'
    ? v >= 0
      ? head(0, v)
      : head(1, -1 - v)
    : Buffer.isBuffer(v)
      ? Buffer.concat([head(2, v.length), v])
      : typeof v === 'string'
        ? Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
        : Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);

export class Authenticator {
  readonly credentialId = randomBytes(32);
  private readonly privateKey: KeyObject;
  private readonly cose: Buffer;
  counter = 0;
  constructor(
    readonly kind: 'ec' | 'ed25519' | 'rsa' = 'ec',
    readonly counting = false,
  ) {
    if (kind === 'ec') {
      const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = pair.publicKey.export({ format: 'jwk' });
      this.privateKey = pair.privateKey;
      this.cose = cbor(new Map<number, Enc>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
    } else if (kind === 'ed25519') {
      const pair = generateKeyPairSync('ed25519');
      this.privateKey = pair.privateKey;
      this.cose = cbor(new Map<number, Enc>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url')]]));
    } else {
      const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const jwk = pair.publicKey.export({ format: 'jwk' });
      this.privateKey = pair.privateKey;
      this.cose = cbor(new Map<number, Enc>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n!, 'base64url')], [-2, Buffer.from(jwk.e!, 'base64url')]]));
    }
  }

  private clientData(type: string, challenge: string, origin: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  create(challenge: string, o: { origin?: string; rpId?: string; flags?: number } = {}) {
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([sha256(o.rpId ?? 'localhost'), Buffer.from([o.flags ?? 0x45]), Buffer.alloc(4), Buffer.alloc(16), idLength, this.credentialId, this.cose]);
    const attestationObject = cbor(new Map<string, Enc>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: this.credentialId.toString('base64url'),
      response: { clientDataJSON: this.clientData('webauthn.create', challenge, o.origin ?? ORIGIN).toString('base64url'), attestationObject: attestationObject.toString('base64url'), transports: ['internal'] },
    };
  }

  get(challenge: string, o: { origin?: string; rpId?: string; flags?: number; type?: string; userHandle?: string } = {}) {
    if (this.counting) this.counter++;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(o.rpId ?? 'localhost'), Buffer.from([o.flags ?? 0x05]), counter]);
    const clientData = this.clientData(o.type ?? 'webauthn.get', challenge, o.origin ?? ORIGIN);
    const signature = sign(this.kind === 'ed25519' ? null : 'sha256', Buffer.concat([authData, sha256(clientData)]), this.privateKey);
    return {
      id: this.credentialId.toString('base64url'),
      response: { clientDataJSON: clientData.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: signature.toString('base64url'), userHandle: o.userHandle },
    };
  }
}
