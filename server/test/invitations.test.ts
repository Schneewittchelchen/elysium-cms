import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN, createTestApp, type TestApp } from './helpers';
import { createLink } from '../src/auth/links';
import { setPasswordFromCli } from '../src/core/cli-actions';
import { hashPassword } from '../src/lib/crypto';

/** Einladungen per Mail und „Link zum Zurücksetzen senden“ aus der Benutzerverwaltung */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const PUBLIC = 'https://cms.example.com';
const SMTP = { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'cms', password: 'mail-geheim', fromAddress: 'cms@example.com', fromName: 'Elysium' };
const BEA = { name: 'Bea Neu', email: 'bea@example.com' };
const NEW_PASSWORD = 'ganz-neues-passwort-1';
const UNREACHABLE = 'Mail-Server nicht erreichbar – Server und Port prüfen.';

const api = (method: string, url: string, payload?: unknown, cookie: string | null = t.token) =>
  t.req({ method: method as 'GET', url, payload: payload as object, cookie: cookie ?? undefined });
const getLink = (token: string) => api('GET', `/api/auth/link?token=${encodeURIComponent(token)}`, undefined, null);
const useToken = (token: string, password = NEW_PASSWORD) => api('POST', '/api/auth/link', { token, password }, null);
const login = (email: string, password: string) => api('POST', '/api/auth/login', { email, password }, null);
const mailsTo = (email: string) => t.mails.filter((m) => m.to === email);
const inviteToken = (text: string) => /\/admin\/invite\?token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const resetToken = (text: string) => /\/admin\/reset\?token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const lastInviteTo = (email: string) => inviteToken(mailsTo(email).at(-1)?.text ?? '');
const userRow = (email: string) =>
  t.ctx.db.prepare('SELECT id, password_hash, invited_at, is_active FROM users WHERE email = ?').get(email) as
    | { id: number; password_hash: string; invited_at: string | null; is_active: number }
    | undefined;
const listed = async (email: string) =>
  ((await api('GET', '/api/admin/users')).json() as { email: string; isLocked: boolean; invitation: { sentAt: string; expired: boolean } | null }[]).find((u) => u.email === email)!;
const adminRoleId = () => (t.ctx.db.prepare('SELECT id FROM roles WHERE is_system = 1').get() as { id: number }).id;

/** App mit eingerichtetem Mail-Versand (Mails landen in `t.mails`) */
async function setup(opts: Parameters<typeof createTestApp>[0] = { mail: 'capture' }) {
  t = await createTestApp({ ...opts, config: { publicUrl: PUBLIC, ...opts.config } });
  const res = await api('PUT', '/api/admin/mail', SMTP);
  expect(res.statusCode, res.body).toBe(200);
}

async function role(name: string, permissions: string[], pageMounts: number[] = []) {
  const res = await api('POST', '/api/admin/roles', { name, permissions, pageMounts });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number }).id;
}

async function invite(extra: Record<string, unknown> = {}, cookie: string | null = t.token) {
  const res = await api('POST', '/api/admin/users', { ...BEA, invite: true, roleIds: [await role(`Ansehen ${t.mails.length}`, ['pages.view'])], ...extra }, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: number; mailSent: boolean; mailError?: string };
}

async function createUser(email: string, roleIds: number[], password = 'auch-geheim-456') {
  const res = await api('POST', '/api/admin/users', { name: email, email, password, roleIds });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { id: number }).id;
}

describe('Einladungen', () => {
  it('invited users cannot sign in before setting a password', async () => {
    await setup();
    const res = await invite();
    expect(res).toEqual({ id: res.id, mailSent: true });
    expect(userRow(BEA.email)).toMatchObject({ id: res.id, password_hash: '!invited' });
    expect(userRow(BEA.email)!.invited_at).toBeTruthy();
    // Die Mail kommt an, mit dem Link zur Einladungsseite (Adresse aus der Konfiguration)
    const [mail] = mailsTo(BEA.email);
    expect(mail!.subject).toBe('Einladung zu Testseite');
    expect(mail!.text).toContain(`${ADMIN.name} hat dich zu Testseite eingeladen`);
    expect(mail!.text).toContain(`${PUBLIC}/admin/invite?token=`);
    expect(lastInviteTo(BEA.email)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Der Platzhalter passt nie, ein beliebiges Passwort auch nicht
    for (const password of ['!invited', 'irgendein-passwort-9']) {
      const attempt = await login(BEA.email, password);
      expect(attempt.statusCode).toBe(401);
      expect(attempt.json()).toMatchObject({ error: 'INVALID_CREDENTIALS' });
    }
    // Behandelt wie eine unbekannte Adresse: Versuche zählen nicht als Fehlversuche für dieses Konto
    for (let i = 0; i < 5; i++) expect((await login(BEA.email, 'falsch-falsch-1')).statusCode).toBe(401);
    expect((await listed(BEA.email)).isLocked).toBe(false);
    // In der Benutzerliste als offene Einladung erkennbar
    const bea = await listed(BEA.email);
    expect(bea.invitation).toMatchObject({ expired: false });
    expect(Date.parse(bea.invitation!.sentAt)).toBeGreaterThan(Date.now() - 60_000);
    expect((await listed(ADMIN.email)).invitation).toBeNull();
    // Im Aktivitätsprotokoll, ohne Token
    const entries = t.ctx.db.prepare("SELECT action, summary FROM audit_log WHERE action LIKE 'user.%'").all() as { action: string; summary: string }[];
    expect(entries.map((e) => e.action)).toEqual(expect.arrayContaining(['user.create', 'user.invite']));
    expect(JSON.stringify(entries)).not.toContain(lastInviteTo(BEA.email));
  });

  it('accepting the invitation sets the password and clears invited_at', async () => {
    await setup();
    await invite();
    const token = lastInviteTo(BEA.email);
    expect((await getLink(token)).json()).toMatchObject({ kind: 'invite', name: BEA.name, inactive: false });
    const res = await useToken(token);
    expect(res.statusCode, res.body).toBe(200);
    expect(userRow(BEA.email)!.invited_at).toBeNull();
    expect((await listed(BEA.email)).invitation).toBeNull();
    expect((await login(BEA.email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('invite needs mail setup', async () => {
    t = await createTestApp({ mail: 'capture', config: { publicUrl: PUBLIC } });
    const res = await api('POST', '/api/admin/users', { ...BEA, invite: true });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ message: 'Der Mail-Versand ist nicht eingerichtet.' });
    expect(userRow(BEA.email)).toBeUndefined();
    // Ohne Einladung bleibt das Passwort Pflicht – mit Einladung ist es nicht erlaubt
    expect((await api('POST', '/api/admin/users', BEA)).statusCode).toBe(422);
    expect((await api('POST', '/api/admin/users', { ...BEA, password: 'auch-geheim-456' })).statusCode).toBe(200);
  });

  it('refuses a password together with an invitation', async () => {
    await setup();
    const res = await api('POST', '/api/admin/users', { ...BEA, invite: true, password: 'auch-geheim-456' });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ details: { fields: { password: 'Bei einer Einladung legt die Person ihr Passwort selbst fest.' } } });
    expect(userRow(BEA.email)).toBeUndefined();
  });

  it('writes the invitation in the person’s language, else in the inviting admin’s', async () => {
    await setup();
    await invite({ uiLanguage: 'en' });
    expect(mailsTo(BEA.email).at(-1)!.subject).toBe('Invitation to Testseite');
    // Ohne eigene Sprache: die des Admins
    expect((await api('PATCH', '/api/auth/me', { name: ADMIN.name, email: ADMIN.email, uiLanguage: 'fr' })).statusCode).toBe(200);
    await invite({ email: 'cleo@example.com' });
    expect(mailsTo('cleo@example.com').at(-1)!.text).toContain('vous invite');
    // Die Seite hinter dem Link nennt dieselbe Sprache wie die Mail
    expect((await getLink(lastInviteTo(BEA.email))).json()).toMatchObject({ uiLanguage: 'en' });
    expect((await getLink(lastInviteTo('cleo@example.com'))).json()).toMatchObject({ uiLanguage: 'fr' });
  });

  it('resend replaces the old link', async () => {
    await setup();
    const { id } = await invite();
    const first = lastInviteTo(BEA.email);
    const res = await api('POST', `/api/admin/users/${id}/invite`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true, mailSent: true });
    expect(mailsTo(BEA.email)).toHaveLength(2);
    const second = lastInviteTo(BEA.email);
    expect(second).not.toBe(first);
    expect((await getLink(first)).statusCode).toBe(410);
    expect((await getLink(second)).statusCode).toBe(200);
    const audit = t.ctx.db.prepare("SELECT summary FROM audit_log WHERE action = 'user.invite' ORDER BY id DESC").get() as { summary: string };
    expect(audit.summary).toContain('erneut');
    expect(audit.summary).not.toContain(second);
  });

  it('resend is refused once accepted', async () => {
    await setup();
    const { id } = await invite();
    expect((await useToken(lastInviteTo(BEA.email))).statusCode).toBe(200);
    const res = await api('POST', `/api/admin/users/${id}/invite`, {});
    expect(res.statusCode).toBe(409);
    expect(mailsTo(BEA.email)).toHaveLength(1);
    // Auch für Konten, die nie eingeladen waren
    const ada = userRow(ADMIN.email)!.id;
    expect((await api('POST', `/api/admin/users/${ada}/invite`, {})).statusCode).toBe(409);
    expect(t.ctx.db.prepare("SELECT COUNT(*) AS c FROM auth_links WHERE kind = 'invite'").get()).toEqual({ c: 1 });
  });

  it('never resends to an invited account that already has a passkey', async () => {
    await setup();
    const { id } = await invite();
    t.ctx.db
      .prepare("INSERT INTO passkeys (user_id, credential_id, public_key, alg, rp_id, name, created_at) VALUES (?, 'cred-1', 'key', -7, 'cms.example.com', 'Laptop', ?)")
      .run(id, new Date().toISOString());
    expect((await api('POST', `/api/admin/users/${id}/invite`, {})).statusCode).toBe(409);
    // Auch der offene Link setzt dann nichts mehr (er übersprünge die Bestätigung mit dem Passkey)
    const token = lastInviteTo(BEA.email);
    expect((await getLink(token)).statusCode).toBe(410);
    expect((await useToken(token)).statusCode).toBe(410);
    expect(userRow(BEA.email)!.password_hash).toBe('!invited');
  });

  it('an invite link never overwrites a password set in the meantime', async () => {
    await setup();
    const ada = userRow(ADMIN.email)!;
    // Ein Einladungs-Link für ein Konto, das längst ein Passwort hat (z. B. vor dem Setzen angelegt)
    const token = createLink(t.ctx.db, ada.id, 'invite', ada.id);
    expect((await getLink(token)).statusCode).toBe(410);
    expect((await useToken(token)).statusCode).toBe(410);
    expect(userRow(ADMIN.email)!.password_hash).toBe(ada.password_hash);
    expect((await login(ADMIN.email, ADMIN.password)).statusCode).toBe(200);
  });

  it('a password set by an admin ends the invitation', async () => {
    await setup();
    const { id } = await invite();
    const token = lastInviteTo(BEA.email);
    expect((await api('PATCH', `/api/admin/users/${id}`, { password: 'vom-admin-gesetzt-7' })).statusCode).toBe(200);
    expect(userRow(BEA.email)!.invited_at).toBeNull();
    expect((await listed(BEA.email)).invitation).toBeNull();
    expect((await getLink(token)).statusCode).toBe(410);
    expect((await useToken(token)).statusCode).toBe(410);
    expect((await login(BEA.email, 'vom-admin-gesetzt-7')).statusCode).toBe(200);
    expect((await api('POST', `/api/admin/users/${id}/invite`, {})).statusCode).toBe(409);
  });

  it('a password set on the command line ends the invitation', async () => {
    await setup();
    const { id } = await invite();
    const token = lastInviteTo(BEA.email);
    setPasswordFromCli(t.ctx.db, id, await hashPassword('von-der-konsole-8'), false);
    expect(userRow(BEA.email)!.invited_at).toBeNull();
    expect((await getLink(token)).statusCode).toBe(410);
    expect((await login(BEA.email, 'von-der-konsole-8')).statusCode).toBe(200);
  });

  it('invited admins do not count as active admins', async () => {
    await setup();
    const { id: bea } = await invite({ roleIds: [adminRoleId()] });
    const ada = userRow(ADMIN.email)!.id;
    const editor = await role('Nur Seiten ansehen', ['pages.view']);
    // Ada ist die einzige echte Administratorin – Bea hat die Einladung noch nicht angenommen
    const res = await api('PATCH', `/api/admin/users/${ada}`, { roleIds: [editor] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ message: 'Es muss mindestens ein aktiver Administrator übrig bleiben.' });
    // Ein Passwort vom Admin macht Bea zu einem normalen Konto – dann zählt sie
    expect((await api('PATCH', `/api/admin/users/${bea}`, { password: 'vom-admin-gesetzt-7' })).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/users/${ada}`, { roleIds: [editor] })).statusCode).toBe(200);
  });

  it('changing the email voids open links', async () => {
    await setup();
    const { id } = await invite();
    const token = lastInviteTo(BEA.email);
    // Ohne neue Adresse bleibt der Link gültig (der Dialog schickt die Adresse immer mit)
    expect((await api('PATCH', `/api/admin/users/${id}`, { name: 'Bea Neumann', email: BEA.email.toUpperCase() })).statusCode).toBe(200);
    expect((await getLink(token)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/users/${id}`, { email: 'bea.neu@example.com' })).statusCode).toBe(200);
    expect((await getLink(token)).statusCode).toBe(410);
    expect((await useToken(token)).statusCode).toBe(410);
    expect((await listed('bea.neu@example.com')).invitation).toMatchObject({ expired: true });
    // Auch ein Link zum Zurücksetzen gilt nach dem Wechsel nicht mehr
    const eva = await createUser('eva@example.com', [await role('Ansehen', ['pages.view'])]);
    expect((await api('POST', `/api/admin/users/${eva}/reset-link`, {})).statusCode).toBe(200);
    const reset = resetToken(mailsTo('eva@example.com').at(-1)!.text);
    expect((await getLink(reset)).statusCode).toBe(200);
    expect((await api('PATCH', `/api/admin/users/${eva}`, { email: 'eva.neu@example.com' })).statusCode).toBe(200);
    expect((await getLink(reset)).statusCode).toBe(410);
  });

  it('a new address in the own profile voids open links too', async () => {
    await setup();
    const ada = userRow(ADMIN.email)!.id;
    const token = createLink(t.ctx.db, ada, 'reset', null);
    expect((await getLink(token)).statusCode).toBe(200);
    // Nur Name geändert: Der Link bleibt
    expect((await api('PATCH', '/api/auth/me', { name: 'Ada A.', email: ADMIN.email })).statusCode).toBe(200);
    expect((await getLink(token)).statusCode).toBe(200);
    expect((await api('PATCH', '/api/auth/me', { name: 'Ada A.', email: 'ada.neu@example.com', currentPassword: ADMIN.password })).statusCode).toBe(200);
    expect((await getLink(token)).statusCode).toBe(410);
  });

  it('inactive invited account', async () => {
    await setup();
    const { id } = await invite({ isActive: false });
    const mail = mailsTo(BEA.email).at(-1)!;
    expect(mail.text).toContain('freigeschaltet');
    const token = lastInviteTo(BEA.email);
    expect((await getLink(token)).json()).toMatchObject({ kind: 'invite', inactive: true });
    expect((await useToken(token)).statusCode).toBe(200);
    expect((await login(BEA.email, NEW_PASSWORD)).statusCode).toBe(401);
    expect((await api('PATCH', `/api/admin/users/${id}`, { isActive: true })).statusCode).toBe(200);
    expect((await login(BEA.email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('shows an expired invitation', async () => {
    await setup();
    const { id } = await invite();
    t.ctx.db.prepare('UPDATE auth_links SET expires_at = ? WHERE user_id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    expect((await listed(BEA.email)).invitation).toMatchObject({ expired: true });
    // Erneut senden: wieder offen
    expect((await api('POST', `/api/admin/users/${id}/invite`, {})).statusCode).toBe(200);
    expect((await listed(BEA.email)).invitation).toMatchObject({ expired: false });
  });

  it('failed mail keeps the account', async () => {
    const failing = () => ({
      sendMail: async () => {
        throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNECTION' });
      },
    });
    await setup({ mailTransport: failing });
    const res = await invite();
    expect(res).toEqual({ id: res.id, mailSent: false, mailError: UNREACHABLE });
    expect(userRow(BEA.email)).toMatchObject({ id: res.id, password_hash: '!invited' });
    expect((await listed(BEA.email)).invitation).toMatchObject({ expired: false });
    const audit = t.ctx.db.prepare("SELECT summary FROM audit_log WHERE action = 'user.invite'").get() as { summary: string };
    expect(audit.summary).toContain(UNREACHABLE);
    // Erneut senden meldet den Fehler genauso
    const again = await api('POST', `/api/admin/users/${res.id}/invite`, {});
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ ok: true, mailSent: false, mailError: UNREACHABLE });
  });

  it('a failed resend keeps the invitation that already went out', async () => {
    let down = false;
    const sent: string[] = [];
    const flaky = () => ({
      sendMail: async (m: { text: string }) => {
        if (down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNECTION' });
        sent.push(m.text);
      },
    });
    await setup({ mailTransport: flaky });
    const { id } = await invite();
    const first = inviteToken(sent[0]!);
    down = true;
    const again = await api('POST', `/api/admin/users/${id}/invite`, {});
    expect(again.json()).toEqual({ ok: true, mailSent: false, mailError: UNREACHABLE });
    // Der erste Link gilt weiter, der neue (nie zugestellte) ist weg – die Liste zeigt die Einladung weiter als offen
    expect((await getLink(first)).statusCode).toBe(200);
    expect(t.ctx.db.prepare("SELECT COUNT(*) AS n FROM auth_links WHERE kind = 'invite'").get()).toEqual({ n: 1 });
    expect((await listed(BEA.email)).invitation).toMatchObject({ expired: false });
  });
});

describe('Link zum Zurücksetzen aus der Benutzerverwaltung', () => {
  it('reset link from admin', async () => {
    await setup();
    const eva = await createUser('eva@example.com', [await role('Ansehen', ['pages.view'])]);
    const res = await api('POST', `/api/admin/users/${eva}/reset-link`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true, mailSent: true });
    const [mail] = mailsTo('eva@example.com');
    expect(mail!.subject).toBe('Neues Passwort für Testseite');
    const token = resetToken(mail!.text);
    expect((await getLink(token)).json()).toMatchObject({ kind: 'reset' });
    expect((await useToken(token)).statusCode).toBe(200);
    expect((await login('eva@example.com', NEW_PASSWORD)).statusCode).toBe(200);
    // Wie bei „Passwort vergessen“ ohne Urheber am Link – wer ihn ausgelöst hat, steht im Aktivitätsprotokoll
    expect(t.ctx.db.prepare("SELECT created_by FROM auth_links WHERE kind = 'reset'").get()).toEqual({ created_by: null });
    const audit = t.ctx.db.prepare("SELECT user_id, summary FROM audit_log WHERE action = 'user.reset-link'").get() as { user_id: number; summary: string };
    expect(audit.user_id).toBe(userRow(ADMIN.email)!.id);
    expect(audit.summary).toContain('eva@example.com');
    expect(audit.summary).not.toContain(token);
  });

  it('a failed reset mail keeps the earlier reset link', async () => {
    let down = false;
    const sent: string[] = [];
    const flaky = () => ({
      sendMail: async (m: { text: string }) => {
        if (down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNECTION' });
        sent.push(m.text);
      },
    });
    await setup({ mailTransport: flaky });
    const eva = await createUser('eva@example.com', [await role('Ansehen', ['pages.view'])]);
    expect((await api('POST', `/api/admin/users/${eva}/reset-link`, {})).json()).toEqual({ ok: true, mailSent: true });
    const earlier = resetToken(sent[0]!);
    down = true;
    expect((await api('POST', `/api/admin/users/${eva}/reset-link`, {})).json()).toEqual({ ok: true, mailSent: false, mailError: UNREACHABLE });
    expect((await getLink(earlier)).statusCode).toBe(200);
    // Ging die neue Mail hinaus, gilt nur noch sie
    down = false;
    expect((await api('POST', `/api/admin/users/${eva}/reset-link`, {})).json()).toEqual({ ok: true, mailSent: true });
    expect((await getLink(earlier)).statusCode).toBe(410);
    expect((await getLink(resetToken(sent[1]!))).statusCode).toBe(200);
  });

  it('is refused for open invitations, unknown people and the own account', async () => {
    await setup();
    const { id } = await invite();
    const res = await api('POST', `/api/admin/users/${id}/reset-link`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ message: 'Diese Person hat die Einladung noch nicht angenommen – sende ihr stattdessen die Einladung erneut.' });
    expect((await api('POST', '/api/admin/users/9999/reset-link', {})).statusCode).toBe(404);
    const own = await api('POST', `/api/admin/users/${userRow(ADMIN.email)!.id}/reset-link`, {});
    expect(own.statusCode).toBe(400);
    expect(own.json()).toMatchObject({ message: 'Dein eigenes Passwort änderst du im Profil – mit deinem aktuellen Passwort.' });
    expect(t.ctx.db.prepare("SELECT COUNT(*) AS c FROM auth_links WHERE kind = 'reset'").get()).toEqual({ c: 0 });
    expect(mailsTo(ADMIN.email)).toHaveLength(0);
  });

  it('reset link and resend need mail setup', async () => {
    await setup();
    const { id: bea } = await invite();
    const eva = await createUser('eva@example.com', [await role('Ansehen', ['pages.view'])]);
    // Mail-Versand wieder abgeschaltet (Einstellungen geleert)
    t.ctx.settings.set('mail', {});
    expect(t.ctx.mail.configured()).toBe(false);
    for (const url of [`/api/admin/users/${eva}/reset-link`, `/api/admin/users/${bea}/invite`]) {
      const res = await api('POST', url, {});
      expect(res.statusCode, url).toBe(400);
      expect(res.json()).toMatchObject({ message: 'Der Mail-Versand ist nicht eingerichtet.' });
    }
    expect(t.mails).toHaveLength(1);
    expect(t.ctx.db.prepare('SELECT COUNT(*) AS c FROM auth_links').get()).toEqual({ c: 1 });
  });

  it('switched off: no invitations or links, a link sent earlier still works', async () => {
    await setup();
    const { id: bea } = await invite();
    const token = lastInviteTo(BEA.email);
    const eva = await createUser('eva@example.com', [await role('Ansehen', ['pages.view'])]);
    expect((await api('PUT', '/api/admin/mail/enabled', { enabled: false })).statusCode).toBe(200);
    // Beim Anlegen einladen: dieselbe Meldung wie ohne Einrichtung
    const created = await api('POST', '/api/admin/users', { name: 'Cleo', email: 'cleo@example.com', invite: true, roleIds: [adminRoleId()] });
    expect(created.statusCode).toBe(400);
    expect(created.json()).toMatchObject({ message: 'Der Mail-Versand ist nicht eingerichtet.' });
    expect(userRow('cleo@example.com')).toBeUndefined();
    for (const url of [`/api/admin/users/${eva}/reset-link`, `/api/admin/users/${bea}/invite`]) {
      const res = await api('POST', url, {});
      expect(res.statusCode, url).toBe(400);
      expect(res.json()).toMatchObject({ message: 'Der Mail-Versand ist nicht eingerichtet.' });
    }
    expect(t.mails).toHaveLength(1);
    // Die Einladung von vorher lässt sich weiterhin annehmen
    expect((await useToken(token)).statusCode).toBe(200);
    expect((await login(BEA.email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('a manager restricted to a page area only reaches people in that area', async () => {
    await setup();
    const page = async (title: string) => ((await api('POST', '/api/admin/pages', { title, parentId: null })).json() as { id: number }).id;
    const a = await page('Bereich A');
    const b = await page('Bereich B');
    const manager = await role('Verwaltung A', ['pages.view', 'users.manage'], [a]);
    const inA = await role('Lesen A', ['pages.view'], [a]);
    const inB = await role('Lesen B', ['pages.view'], [b]);
    await createUser('rita@example.com', [manager]);
    const rita = await t.login('rita@example.com', 'auch-geheim-456');
    const outside = await createUser('otto@example.com', [inB]);
    const inside = await createUser('ina@example.com', [inA]);
    // Wie beim Ändern: draußen nicht …
    expect((await api('POST', `/api/admin/users/${outside}/reset-link`, {}, rita)).statusCode).toBe(403);
    const invited = await invite({ roleIds: [inB] });
    expect((await api('POST', `/api/admin/users/${invited.id}/invite`, {}, rita)).statusCode).toBe(403);
    expect(mailsTo('otto@example.com')).toHaveLength(0);
    expect(mailsTo(BEA.email)).toHaveLength(1);
    // … drinnen schon
    expect((await api('POST', `/api/admin/users/${inside}/reset-link`, {}, rita)).statusCode).toBe(200);
    expect(mailsTo('ina@example.com')).toHaveLength(1);
    // Einladen nur mit Rollen im eigenen Bereich
    const own = await api('POST', '/api/admin/users', { name: 'Ida', email: 'ida@example.com', invite: true, roleIds: [inA] }, rita);
    expect(own.statusCode, own.body).toBe(200);
    expect((await api('POST', '/api/admin/users', { name: 'Ole', email: 'ole@example.com', invite: true, roleIds: [inB] }, rita)).statusCode).toBe(403);
    // Die Einladung nennt die einladende Person
    expect(mailsTo('ida@example.com')[0]!.text).toContain('rita@example.com hat dich zu Testseite eingeladen');
  });
});
