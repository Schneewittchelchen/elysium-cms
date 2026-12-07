/** Passkeys im Browser: Übersetzen zwischen dem JSON des Backends und den Binärdaten, die der Browser erwartet. */

const toBytes = (text: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const toText = (buf: ArrayBuffer | null | undefined): string | undefined => {
  if (!buf) return undefined;
  let bin = '';
  for (const byte of new Uint8Array(buf)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Passkeys gibt es nur über https (oder localhost) und in Browsern, die sie kennen */
export const passkeysSupported = () => typeof window.PublicKeyCredential === 'function' && !!navigator.credentials && window.isSecureContext;

export interface CreationOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout: number;
  attestation: AttestationConveyancePreference;
  authenticatorSelection: AuthenticatorSelectionCriteria;
  excludeCredentials: { type: 'public-key'; id: string }[];
}
export interface RequestOptions {
  challenge: string;
  /** Fehlt sie, nimmt der Browser die eigene Adresse */
  rpId?: string;
  timeout: number;
  userVerification: UserVerificationRequirement;
  /** Nur diese Passkeys kommen in Frage (z. B. die eines bestimmten Kontos) */
  allowCredentials?: { type: 'public-key'; id: string }[];
}

export async function createPasskey(options: CreationOptions) {
  const credential = (await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: toBytes(options.challenge),
      user: { ...options.user, id: toBytes(options.user.id) },
      excludeCredentials: options.excludeCredentials.map((c) => ({ ...c, id: toBytes(c.id) })),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new DOMException('Abgebrochen', 'NotAllowedError');
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    id: credential.id,
    response: {
      clientDataJSON: toText(response.clientDataJSON)!,
      attestationObject: toText(response.attestationObject)!,
      transports: typeof response.getTransports === 'function' ? response.getTransports() : [],
    },
  };
}

export async function getPasskey(options: RequestOptions) {
  const { allowCredentials, ...rest } = options;
  const credential = (await navigator.credentials.get({
    publicKey: {
      ...rest,
      challenge: toBytes(options.challenge),
      ...(allowCredentials ? { allowCredentials: allowCredentials.map((c) => ({ ...c, id: toBytes(c.id) })) } : {}),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new DOMException('Abgebrochen', 'NotAllowedError');
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    response: {
      clientDataJSON: toText(response.clientDataJSON)!,
      authenticatorData: toText(response.authenticatorData)!,
      signature: toText(response.signature)!,
      userHandle: toText(response.userHandle) ?? null,
    },
  };
}

/** Meldungen des Browsers verständlich machen; `null` = die Person hat selbst abgebrochen (kein Fehler) */
export function passkeyProblem(err: unknown): string | null {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') return null;
  if (name === 'InvalidStateError') return 'Auf diesem Gerät gibt es für dein Konto schon einen Passkey.';
  if (name === 'SecurityError') return 'Passkeys funktionieren nur über https und unter einem Domainnamen (nicht unter einer IP-Adresse).';
  if (name === 'NotSupportedError') return 'Dieses Gerät kann keine Passkeys mit Prüfung der Person anlegen.';
  return err instanceof Error ? err.message : 'Das hat nicht geklappt.';
}

/** Vorschlag für den Namen: Gerät und Browser, z. B. „Mac · Chrome“ */
export function suggestPasskeyName(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Gerät';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${device} · ${browser}` : device;
}
