import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import { SESSION_COOKIE } from '../src/auth/session';
import { base32Decode, base32Encode, totpAt, totpStep, verifyTotp } from '../src/auth/totp';
import { Authenticator, ORIGIN } from './passkey-device';

/** Freiwilliger Anmeldeschutz: Authenticator-App (TOTP) und Passkeys */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const HOST = { origin: ORIGIN, host: 'localhost:4000' };
/** `cookie: null` = nicht angemeldet */
const api = (method: string, url: string, payload?: unknown, cookie: string | null | undefined = t.token, headers: Record<string, string> = HOST) =>
  t.req({ method: method as 'GET', url, payload: payload as object, cookie: cookie ?? undefined, headers });
const cookieOf = (res: { cookies: { name: string; value: string }[] }) => res.cookies.find((c) => c.name === SESSION_COOKIE)?.value;
const login = (extra: Record<string, unknown> = {}, email = ADMIN.email, password = ADMIN.password) =>
  t.req({ method: 'POST', url: '/api/auth/login', payload: { email, password, ...extra } });

/** App einrichten wie am Handy: Geheimnis holen, mit dem ersten Code bestätigen */
async function enableTotp(cookie = t.token, password = ADMIN.password) {
  const setup = await api('POST', '/api/auth/totp/setup', { currentPassword: password }, cookie);
  expect(setup.statusCode, setup.body).toBe(200);
  const { secret } = setup.json() as { secret: string; uri: string };
  const res = await api('POST', '/api/auth/totp/enable', { code: totpAt(secret, totpStep()) }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return { secret, recoveryCodes: (res.json() as { recoveryCodes: string[] }).recoveryCodes };
}
/** Ein Code, der gilt und noch nicht verbraucht ist (der aktuelle Zeitschritt ging beim Einrichten drauf) */
const freshCode = (secret: string, offset = 1) => totpAt(secret, totpStep() + offset);

describe('Authenticator-App', () => {
  it('rechnet wie im Standard (RFC 6238) und nimmt jeden Code nur einmal', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(totpAt(secret, 1)).toBe('287082'); // T = 59 s
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(secret, Math.floor(20000000000 / 30))).toBe('353130');

    const at = 1111111109_000;
    const step = Math.floor(1111111109 / 30);
    expect(verifyTotp(secret, '081804', null, at)).toBe(step);
    expect(verifyTotp(secret, '081 804', null, at)).toBe(step);
    expect(verifyTotp(secret, '081804', step, at)).toBeNull(); // schon verbraucht
    expect(verifyTotp(secret, '081804', null, at + 90_000)).toBeNull(); // zu alt
    expect(verifyTotp(secret, '000000', null, at)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', null, at)).toBeNull();
  });

  it('ist freiwillig: ohne Einrichtung bleibt die Anmeldung, wie sie war', async () => {
    t = await createTestApp();
    const res = await login();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
    expect(cookieOf(res)).toBeTruthy();
    const security = (await api('GET', '/api/auth/security')).json();
    expect(security).toEqual({ totp: { enabled: false, enabledAt: null, recoveryCodesLeft: 0 }, passkeys: [] });
  });

  it('verlangt nach dem Einschalten Passwort und Code – erst dann gibt es eine Sitzung', async () => {
    t = await createTestApp();
    const { secret } = await enableTotp();

    const first = await login();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: false, twoFactor: true });
    expect(cookieOf(first)).toBeUndefined();

    const wrong = await login({ code: '000000' });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toBe('INVALID_CODE');
    expect(cookieOf(wrong)).toBeUndefined();

    const code = freshCode(secret);
    const ok = await login({ code });
    expect(ok.statusCode, ok.body).toBe(200);
    const cookie = cookieOf(ok)!;
    expect((await api('GET', '/api/auth/me', undefined, cookie)).statusCode).toBe(200);

    // Derselbe Code ein zweites Mal (mitgelesen): abgelehnt
    expect((await login({ code })).statusCode).toBe(401);
    // Ein Code allein reicht nicht – das Passwort muss weiterhin stimmen
    expect((await login({ code: freshCode(secret, 1) }, ADMIN.email, 'falsches-passwort')).json().error).toBe('INVALID_CREDENTIALS');
  });

  it('richtet sich nur mit dem aktuellen Passwort und einem richtigen ersten Code ein', async () => {
    t = await createTestApp();
    expect((await api('POST', '/api/auth/totp/setup', { currentPassword: 'falsch-falsch-1' })).statusCode).toBe(400);
    expect((await api('POST', '/api/auth/totp/enable', { code: '123456' })).statusCode).toBe(400); // nichts begonnen

    const setup = (await api('POST', '/api/auth/totp/setup', { currentPassword: ADMIN.password })).json() as { secret: string; uri: string };
    expect(setup.uri).toContain(`secret=${setup.secret}`);
    expect(setup.uri.startsWith('otpauth://totp/Testseite%3A')).toBe(true);
    const bad = await api('POST', '/api/auth/totp/enable', { code: '000000' });
    expect(bad.statusCode).toBe(422);
    // Solange nichts bestätigt ist, ist auch nichts eingeschaltet
    expect((await login()).json()).toMatchObject({ ok: true });
    // Das Geheimnis steht erst nach der Bestätigung in der Datenbank
    expect((t.ctx.db.prepare('SELECT totp_secret FROM users').get() as { totp_secret: string | null }).totp_secret).toBeNull();
  });

  it('meldet beim Einschalten die anderen Sitzungen ab', async () => {
    t = await createTestApp();
    const other = await t.login(ADMIN.email, ADMIN.password);
    expect((await api('GET', '/api/auth/me', undefined, other)).statusCode).toBe(200);
    await enableTotp();
    expect((await api('GET', '/api/auth/me', undefined, other)).statusCode).toBe(401);
    expect((await api('GET', '/api/auth/me')).statusCode).toBe(200);
  });

  it('nimmt jeden Wiederherstellungscode genau einmal und speichert nur Hashes', async () => {
    t = await createTestApp();
    const { recoveryCodes } = await enableTotp();
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    const stored = (t.ctx.db.prepare('SELECT recovery_codes FROM users').get() as { recovery_codes: string }).recovery_codes;
    for (const code of recoveryCodes) expect(stored).not.toContain(code);

    const ok = await login({ code: recoveryCodes[0]!.toUpperCase().replace('-', ' ') });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ ok: true, recoveryCodesLeft: 9 });
    expect((await login({ code: recoveryCodes[0] })).statusCode).toBe(401);

    // Neue Codes machen die alten ungültig
    const fresh = (await api('POST', '/api/auth/totp/recovery-codes', { currentPassword: ADMIN.password }, cookieOf(ok))).json() as { recoveryCodes: string[] };
    expect((await login({ code: recoveryCodes[1] })).statusCode).toBe(401);
    expect((await login({ code: fresh.recoveryCodes[0] })).statusCode).toBe(200);
  });

  it('bremst das Durchprobieren von Codes wie das von Passwörtern', async () => {
    t = await createTestApp();
    const { secret } = await enableTotp();
    for (let i = 0; i < 5; i++) expect((await login({ code: String(100000 + i) })).statusCode).toBe(401);
    // Danach hilft auch der richtige Code nicht mehr – dieser Absender pausiert
    const res = await login({ code: freshCode(secret) });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_CREDENTIALS');
  });

  it('lässt sich nur mit Passwort ausschalten; Admins setzen sie bei anderen zurück, nicht bei sich selbst', async () => {
    t = await createTestApp();
    await enableTotp();
    expect((await api('POST', '/api/auth/totp/disable', { currentPassword: 'falsch-falsch-1' })).statusCode).toBe(400);
    expect((await api('POST', '/api/auth/users/1/reset-security')).statusCode).toBe(404);
    expect((await api('POST', '/api/admin/users/1/reset-security')).statusCode).toBe(400);
    expect((await api('POST', '/api/auth/totp/disable', { currentPassword: ADMIN.password })).statusCode).toBe(200);
    expect((await login()).json()).toMatchObject({ ok: true });

    // Zweites Konto mit eingeschalteter App – der Admin entfernt sie
    const roleId = ((await api('POST', '/api/admin/roles', { name: 'Nur lesen', permissions: ['pages.view'], pageMounts: [] })).json() as { id: number }).id;
    const created = await api('POST', '/api/admin/users', { name: 'Rita', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [roleId] });
    expect(created.statusCode, created.body).toBe(200);
    const ritaId = (created.json() as { id: number }).id;
    const rita = await t.login('rita@example.com', 'auch-geheim-456');
    await enableTotp(rita, 'auch-geheim-456');
    const list = (await api('GET', '/api/admin/users')).json() as { id: number; twoFactor: boolean; passkeys: number }[];
    expect(list.find((u) => u.id === ritaId)).toMatchObject({ twoFactor: true, passkeys: 0 });
    expect(list.find((u) => u.id !== ritaId)).toMatchObject({ twoFactor: false });

    // Rita selbst darf das nicht (keine Benutzerverwaltung)
    const ritaNow = cookieOf(await login({ code: freshCode((t.ctx.db.prepare('SELECT totp_secret FROM users WHERE id = ?').get(ritaId) as { totp_secret: string }).totp_secret) }, 'rita@example.com', 'auch-geheim-456'))!;
    expect((await api('POST', `/api/admin/users/${ritaId}/reset-security`, undefined, ritaNow)).statusCode).toBe(403);
    expect((await api('POST', `/api/admin/users/${ritaId}/reset-security`)).statusCode).toBe(200);
    expect((await login({}, 'rita@example.com', 'auch-geheim-456')).json()).toMatchObject({ ok: true });
    // … und ihre Sitzungen sind beendet
    expect((await api('GET', '/api/auth/me', undefined, ritaNow)).statusCode).toBe(401);
  });
});

// ------------------------------------------------------------------ Passkeys

async function register(device: Authenticator, cookie = t.token, password = ADMIN.password, name = 'Testgerät') {
  const options = await api('POST', '/api/auth/passkeys/options', { currentPassword: password }, cookie);
  expect(options.statusCode, options.body).toBe(200);
  const { id, publicKey } = options.json() as { id: string; publicKey: { challenge: string; rp: { id: string }; excludeCredentials: unknown[] } };
  expect(publicKey.rp.id).toBe('localhost');
  return api('POST', '/api/auth/passkeys', { id, name, credential: device.create(publicKey.challenge) }, cookie);
}
async function challenge() {
  const res = await api('POST', '/api/auth/passkey-login/options', undefined, null);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: string; publicKey: { challenge: string; rpId: string; userVerification: string } };
}
async function passkeyLogin(device: Authenticator, o: Parameters<Authenticator['get']>[1] = {}) {
  const c = await challenge();
  return api('POST', '/api/auth/passkey-login', { id: c.id, credential: device.get(c.publicKey.challenge, o) }, null);
}

describe('Passkeys', () => {
  it('meldet mit einem hinterlegten Passkey an – mit allen drei Schlüsselverfahren', async () => {
    t = await createTestApp();
    for (const kind of ['ec', 'ed25519', 'rsa'] as const) {
      const device = new Authenticator(kind);
      const added = await register(device, t.token, ADMIN.password, `Gerät ${kind}`);
      expect(added.statusCode, added.body).toBe(200);
      const res = await passkeyLogin(device);
      expect(res.statusCode, res.body).toBe(200);
      const me = await api('GET', '/api/auth/me', undefined, cookieOf(res));
      expect(me.json().user.email).toBe(ADMIN.email);
    }
    const security = (await api('GET', '/api/auth/security')).json() as { passkeys: { name: string; lastUsedAt: string | null }[] };
    expect(security.passkeys.map((p) => p.name)).toEqual(['Gerät ec', 'Gerät ed25519', 'Gerät rsa']);
    expect(security.passkeys.every((p) => p.lastUsedAt)).toBe(true);
    // Die Liste nennt nie Schlüssel oder Kennungen
    expect(JSON.stringify(security)).not.toMatch(/credential|public/i);
  });

  it('legt einen Passkey nur mit dem aktuellen Passwort an', async () => {
    t = await createTestApp();
    expect((await api('POST', '/api/auth/passkeys/options', { currentPassword: 'falsch-falsch-1' })).statusCode).toBe(400);
    expect((await api('POST', '/api/auth/passkeys/options', { currentPassword: ADMIN.password }, null)).statusCode).toBe(401);
    // Eine erfundene oder fremde Aufgabe wird nicht angenommen
    const device = new Authenticator();
    expect((await api('POST', '/api/auth/passkeys', { id: 'erfunden', name: 'x', credential: device.create('erfunden') })).statusCode).toBe(400);
    const login = await challenge();
    expect((await api('POST', '/api/auth/passkeys', { id: login.id, name: 'x', credential: device.create(login.publicKey.challenge) })).statusCode).toBe(400);
    expect((await api('GET', '/api/auth/security')).json().passkeys).toEqual([]);
  });

  it('ersetzt Passwort und Code: Anmeldung geht auch bei eingeschalteter Authenticator-App', async () => {
    t = await createTestApp();
    const device = new Authenticator();
    expect((await register(device)).statusCode).toBe(200);
    await enableTotp();
    const res = await passkeyLogin(device);
    expect(res.statusCode, res.body).toBe(200);
    expect(cookieOf(res)).toBeTruthy();
  });

  it('weist Antworten von einer fremden Adresse ab (Phishing)', async () => {
    t = await createTestApp();
    const device = new Authenticator();
    await register(device);
    // Der Browser trägt die Adresse der Seite ein, auf der die Person wirklich ist
    expect((await passkeyLogin(device, { origin: 'https://elysium.example.net' })).statusCode).toBe(401);
    expect((await passkeyLogin(device, { rpId: 'example.net' })).statusCode).toBe(401);
    expect((await passkeyLogin(device, { type: 'webauthn.create' })).statusCode).toBe(401);
    // Eine fremde Seite kann sich auch keine Aufgabe für ihre Adresse holen
    const foreign = await api('POST', '/api/auth/passkey-login/options', undefined, null, { origin: 'https://evil.example', host: 'localhost:4000' });
    expect(foreign.statusCode).toBe(400);
    expect((await api('POST', '/api/auth/passkey-login/options', undefined, null, { host: 'localhost:4000' })).statusCode).toBe(400);
    expect((await passkeyLogin(device)).statusCode).toBe(200);
  });

  it('bindet Passkeys in Produktion an die eingestellte öffentliche Adresse', async () => {
    t = await createTestApp({ config: { production: true, publicUrl: 'https://cms.example.com' } });
    const refused = await api('POST', '/api/auth/passkey-login/options', undefined, null, { origin: 'http://localhost:4000', host: 'localhost:4000' });
    expect(refused.statusCode).toBe(400);
    const ok = await api('POST', '/api/auth/passkey-login/options', undefined, null, { origin: 'https://cms.example.com', host: 'intern:4000' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().publicKey.rpId).toBe('cms.example.com');
  });

  it('nimmt jede Aufgabe nur einmal und nur die eigene Signatur', async () => {
    t = await createTestApp();
    const device = new Authenticator();
    await register(device);
    const c = await challenge();
    const credential = device.get(c.publicKey.challenge);
    expect((await api('POST', '/api/auth/passkey-login', { id: c.id, credential }, null)).statusCode).toBe(200);
    // Mitgeschnittene Antwort noch einmal senden
    expect((await api('POST', '/api/auth/passkey-login', { id: c.id, credential }, null)).statusCode).toBe(400);
    // Antwort auf eine andere Aufgabe
    const c2 = await challenge();
    expect((await api('POST', '/api/auth/passkey-login', { id: c2.id, credential }, null)).statusCode).toBe(401);

    // Fremdes Gerät gibt sich als das hinterlegte aus (gleiche Kennung, anderer Schlüssel)
    const fake = new Authenticator();
    Object.assign(fake, { credentialId: device.credentialId });
    expect((await passkeyLogin(fake)).statusCode).toBe(401);
    // Unbekannter Passkey
    expect((await passkeyLogin(new Authenticator())).statusCode).toBe(401);
    // Passkey eines anderen Kontos vorgeben
    expect((await passkeyLogin(device, { userHandle: Buffer.from('elysium-user-2').toString('base64url') })).statusCode).toBe(401);
    expect((await passkeyLogin(device, { userHandle: Buffer.from('elysium-user-1').toString('base64url') })).statusCode).toBe(200);
  });

  it('verlangt, dass das Gerät die Person geprüft hat', async () => {
    t = await createTestApp();
    const device = new Authenticator();
    // Beim Anlegen: ohne Prüfung der Person kein Passkey
    const options = (await api('POST', '/api/auth/passkeys/options', { currentPassword: ADMIN.password })).json() as { id: string; publicKey: { challenge: string } };
    const res = await api('POST', '/api/auth/passkeys', { id: options.id, name: 'x', credential: device.create(options.publicKey.challenge, { flags: 0x41 }) });
    expect(res.statusCode).toBe(400);
    await register(device);
    // Bei der Anmeldung: nur „anwesend“ (0x01) reicht nicht
    expect((await passkeyLogin(device, { flags: 0x01 })).statusCode).toBe(401);
    expect((await passkeyLogin(device, { flags: 0x04 })).statusCode).toBe(401);
    expect((await passkeyLogin(device)).statusCode).toBe(200);
  });

  it('erkennt kopierte Geräte am Zähler', async () => {
    t = await createTestApp();
    const device = new Authenticator('ec', true);
    await register(device);
    expect((await passkeyLogin(device)).statusCode).toBe(200); // Zähler 1
    expect((await passkeyLogin(device)).statusCode).toBe(200); // Zähler 2
    device.counter = 0; // die Kopie zählt von vorn
    expect((await passkeyLogin(device)).statusCode).toBe(401);
  });

  it('gilt nicht mehr, wenn das Konto deaktiviert oder der Passkey entfernt ist', async () => {
    t = await createTestApp();
    const roleId = ((await api('POST', '/api/admin/roles', { name: 'Nur lesen', permissions: ['pages.view'], pageMounts: [] })).json() as { id: number }).id;
    const ritaId = ((await api('POST', '/api/admin/users', { name: 'Rita', email: 'rita@example.com', password: 'auch-geheim-456', roleIds: [roleId] })).json() as { id: number }).id;
    const rita = await t.login('rita@example.com', 'auch-geheim-456');
    const device = new Authenticator();
    const second = new Authenticator();
    expect((await register(device, rita, 'auch-geheim-456')).statusCode).toBe(200);
    expect((await register(second, rita, 'auch-geheim-456', 'Zweitgerät')).statusCode).toBe(200);
    // Dasselbe Gerät lässt sich nicht bei einem zweiten Konto hinterlegen
    expect((await register(device)).statusCode).toBe(409);

    // Fremde Passkeys kann niemand löschen
    const list = (await api('GET', '/api/auth/security', undefined, rita)).json() as { passkeys: { id: number; name: string }[] };
    expect((await api('DELETE', `/api/auth/passkeys/${list.passkeys[0]!.id}`, { currentPassword: 'x' })).statusCode).toBe(404);
    // Entfernen baut Schutz ab: nur mit dem aktuellen Passwort
    const remove = `/api/auth/passkeys/${list.passkeys[1]!.id}`;
    expect((await api('DELETE', remove, undefined, rita)).statusCode).toBe(422);
    expect((await api('DELETE', remove, { currentPassword: 'falsch' }, rita)).statusCode).toBe(400);
    expect((await api('DELETE', remove, { currentPassword: 'auch-geheim-456' }, rita)).statusCode).toBe(200);
    expect((await passkeyLogin(second)).statusCode).toBe(401);
    expect((await passkeyLogin(device)).statusCode).toBe(200);

    expect((await api('PATCH', `/api/admin/users/${ritaId}`, { isActive: false })).statusCode).toBe(200);
    expect((await passkeyLogin(device)).statusCode).toBe(401);
    expect((await api('PATCH', `/api/admin/users/${ritaId}`, { isActive: true })).statusCode).toBe(200);
    expect((await passkeyLogin(device)).statusCode).toBe(200);

    // Admin setzt den Anmeldeschutz zurück: Passkeys sind weg
    expect((await api('POST', `/api/admin/users/${ritaId}/reset-security`)).statusCode).toBe(200);
    expect((await passkeyLogin(device)).statusCode).toBe(401);
  });

  it('verdaut kaputte Antworten, ohne abzustürzen', async () => {
    t = await createTestApp();
    const device = new Authenticator();
    const junk = [Buffer.from([0x5f, 0xff]), Buffer.from([0xbf]), Buffer.from([0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Buffer.alloc(40, 0x81), randomBytes(200), Buffer.from([0xa1, 0x68])];
    for (const bytes of junk) {
      const options = (await api('POST', '/api/auth/passkeys/options', { currentPassword: ADMIN.password })).json() as { id: string; publicKey: { challenge: string } };
      const credential = device.create(options.publicKey.challenge);
      credential.response.attestationObject = bytes.toString('base64url');
      const res = await api('POST', '/api/auth/passkeys', { id: options.id, name: 'x', credential });
      expect(res.statusCode, res.body).toBe(400);
    }
    expect((await api('GET', '/api/auth/security')).json().passkeys).toEqual([]);
  });
});
