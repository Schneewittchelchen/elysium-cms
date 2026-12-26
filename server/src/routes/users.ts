import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../core/context';
import { now, parseJson } from '../db/connection';
import { hashPassword } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { ALL, grants } from '../auth/permissions';
import { authOf, guard } from '../auth/guard';
import { UI_LANGUAGES, destroyUserSessions, effectiveMounts, revokeUserTokens, type AuthContext } from '../auth/session';
import { INVITED_PASSWORD, createLink, dropLink, linkUrl, stillInvited, voidLinks, voidOlderLinks } from '../auth/links';
import { MailError, mailCause, type OutgoingMail } from '../core/mail';
import { inviteMail, mailLangOf, resetMail } from '../mail/messages';
import { emailSchema, parseId, passwordSchema } from './helpers';

interface RoleRow {
  id: number;
  name: string;
  description: string;
  permissions: string;
  is_system: number;
  page_mounts: string;
  created_at: string;
  updated_at: string;
}

const roleOut = (r: RoleRow, userCount: number) => ({
  id: r.id,
  name: r.name,
  description: r.description,
  permissions: parseJson<string[]>(r.permissions, []),
  isSystem: !!r.is_system,
  pageMounts: parseJson<number[]>(r.page_mounts, []),
  userCount,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** Niemand kann Rechte vergeben, die er selbst nicht hat (verhindert Rechteausweitung). */
function assertCanGrant(auth: AuthContext, permissions: string[]) {
  if (auth.can(ALL)) return;
  const missing = permissions.filter((p) => !grants(auth.user.permissions, p));
  if (missing.length) throw forbidden(`Du kannst keine Rechte vergeben, die du selbst nicht hast: ${missing.join(', ')}`);
}

export async function userRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  type RoleScope = { permissions: string; page_mounts: string };

  const rolesByIds = (roleIds: number[]) => {
    if (roleIds.length === 0) return [];
    const rows = db
      .prepare(`SELECT id, permissions, page_mounts FROM roles WHERE id IN (${roleIds.map(() => '?').join(',')})`)
      .all(...roleIds) as ({ id: number } & RoleScope)[];
    if (rows.length !== new Set(roleIds).size) throw badRequest('Mindestens eine Rolle existiert nicht.');
    return rows;
  };
  const permissionsIn = (roles: RoleScope[]) => roles.flatMap((r) => parseJson<string[]>(r.permissions, []));

  /**
   * Wer selbst auf Seitenbereiche eingeschränkt ist, darf keine Rolle vergeben, ändern oder verwalten, die Seitenrechte
   * für einen größeren Bereich gibt – sonst ließe sich die Einschränkung über die Benutzerverwaltung aushebeln.
   */
  const assertWithinOwnArea = (auth: AuthContext, roles: RoleScope[]) => {
    const own = auth.user.pageMounts;
    if (own === null) return;
    for (const r of roles) {
      if (!parseJson<string[]>(r.permissions, []).some((p) => p === ALL || p.startsWith('pages.'))) continue;
      const mounts = parseJson<number[]>(r.page_mounts, []);
      if (mounts.length === 0 || mounts.some((id) => !ctx.pages.isWithin(id, own))) {
        throw forbidden('Diese Rolle umfasst einen größeren Seitenbereich als deinen eigenen.');
      }
    }
  };

  /**
   * Auch ohne Seitenrechte zählt der Bereich (Extensions richten sich danach, z. B. Einsendungen von Formularen):
   * Ergibt die Kombination „unbeschränkt“ – etwa nur Rollen ohne Bereich –, wäre das mehr als der eigene Bereich.
   * Ohne jede Rolle gibt es keine Rechte und damit nichts zu prüfen.
   */
  const assertCombinedWithinOwnArea = (auth: AuthContext, roles: RoleScope[], message = 'Diese Rollen ergeben zusammen einen größeren Seitenbereich als deinen eigenen.') => {
    const own = auth.user.pageMounts;
    if (own === null || roles.length === 0) return;
    const mounts = effectiveMounts(roles);
    if (mounts === null || mounts.some((id) => !ctx.pages.isWithin(id, own))) throw forbidden(message);
  };

  /** Rollen zuweisen: weder mehr Rechte noch ein größerer Seitenbereich als der eigene. */
  const assertCanAssign = (auth: AuthContext, roleIds: number[]) => {
    const roles = rolesByIds(roleIds);
    assertCanGrant(auth, permissionsIn(roles));
    assertWithinOwnArea(auth, roles);
    assertCombinedWithinOwnArea(auth, roles);
  };

  /** Aktive Administratoren – eingeladene Konten ohne Passwort zählen nicht (sie können sich noch nicht anmelden) */
  const activeAdminCount = () =>
    (
      db
        .prepare(
          `SELECT COUNT(DISTINCT u.id) AS c FROM users u
           JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
           WHERE u.is_active = 1 AND u.invited_at IS NULL AND r.permissions LIKE '%"*"%'`,
        )
        .get() as { c: number }
    ).c;

  /** Rollen eines Benutzers – unabhängig davon, ob er aktiv ist. */
  const rolesOf = (userId: number) =>
    db
      .prepare('SELECT r.permissions, r.page_mounts FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ?')
      .all(userId) as RoleScope[];

  /** Nur wer mindestens alle Rechte (und den Seitenbereich) des Ziels hat, darf es bearbeiten, entsperren oder löschen. */
  const assertCanManageUser = (auth: AuthContext, targetId: number) => {
    const roles = rolesOf(targetId);
    assertCanGrant(auth, permissionsIn(roles));
    assertWithinOwnArea(auth, roles);
    // Sonst ließe sich über ein fremdes Konto (Passwort setzen, Link zum Zurücksetzen) der eigene Bereich verlassen
    assertCombinedWithinOwnArea(auth, roles, 'Diese Person hat einen größeren Seitenbereich als du.');
  };

  /**
   * Nach dem Ändern oder Löschen einer Rolle: Niemand, der sie hatte – auch man selbst –, darf dadurch einen größeren
   * Seitenbereich bekommen als den eigenen (etwa weil die einzige Rolle mit Bereich wegfällt). Läuft in der Transaktion
   * der Änderung; ein Fehler nimmt sie zurück.
   */
  const assertHoldersStayWithinOwnArea = (auth: AuthContext, holderIds: number[]) => {
    for (const id of holderIds) assertCombinedWithinOwnArea(auth, rolesOf(id), 'Damit bekäme jemand einen größeren Seitenbereich als deinen eigenen.');
  };
  const holdersOf = (roleId: number) => (db.prepare('SELECT user_id FROM user_roles WHERE role_id = ?').all(roleId) as { user_id: number }[]).map((h) => h.user_id);

  /** Eine Rolle zu ändern ändert die Rechte aller, die sie haben – das darf nur, wer diese Personen auch direkt bearbeiten dürfte. */
  const assertCanManageHolders = (auth: AuthContext, roleId: number) => {
    const holders = db.prepare('SELECT user_id FROM user_roles WHERE role_id = ?').all(roleId) as { user_id: number }[];
    for (const h of holders) if (h.user_id !== auth.user.id) assertCanManageUser(auth, h.user_id);
  };

  // ---------------------------------------------------------------- Benutzer

  app.get('/api/admin/users', { preHandler: guard('users.manage') }, async () => {
    const users = db
      .prepare(
        `SELECT id, email, name, is_active, last_login_at, locked_until, created_at, totp_enabled_at, ui_language, invited_at,
                (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = users.id) AS passkeys
           FROM users ORDER BY name COLLATE NOCASE`,
      )
      .all() as { id: number; email: string; name: string; is_active: number; last_login_at: string | null; locked_until: string | null; created_at: string; totp_enabled_at: string | null; ui_language: string | null; invited_at: string | null; passkeys: number }[];
    // Je Person die neueste Einladung: Wann ging sie raus, gilt der Link noch?
    const invites = new Map(
      (
        db
          .prepare("SELECT user_id, created_at, expires_at, used_at FROM auth_links WHERE id IN (SELECT MAX(id) FROM auth_links WHERE kind = 'invite' GROUP BY user_id)")
          .all() as { user_id: number; created_at: string; expires_at: string; used_at: string | null }[]
      ).map((l) => [l.user_id, l]),
    );
    const invitation = (u: { id: number; invited_at: string | null }) => {
      if (!u.invited_at) return null;
      const link = invites.get(u.id);
      // Kein offener Link mehr (abgelaufen, aufgeräumt oder nach einer neuen Adresse ungültig): neu einladen
      return { sentAt: link?.created_at ?? u.invited_at, expired: !link || !!link.used_at || Date.parse(link.expires_at) <= Date.now() };
    };
    const links = db.prepare('SELECT ur.user_id, r.id, r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id').all() as {
      user_id: number;
      id: number;
      name: string;
    }[];
    const paused = ctx.loginGuard.blockedUsers();
    return users.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      isActive: !!u.is_active,
      isLocked: (!!u.locked_until && Date.parse(u.locked_until) > Date.now()) || paused.has(u.id),
      lastLoginAt: u.last_login_at,
      createdAt: u.created_at,
      twoFactor: !!u.totp_enabled_at,
      passkeys: u.passkeys,
      uiLanguage: u.ui_language,
      invitation: invitation(u),
      roles: links.filter((l) => l.user_id === u.id).map((l) => ({ id: l.id, name: l.name })),
    }));
  });

  const userInput = z
    .object({
      name: z.string().trim().min(1, 'Name fehlt').max(120),
      email: emailSchema,
      password: passwordSchema.optional(),
      /** Statt eines Passworts: Einladung per Mail – die Person legt ihr Passwort selbst fest */
      invite: z.boolean().default(false),
      roleIds: z.array(z.number().int().positive()).max(50).default([]),
      isActive: z.boolean().default(true),
      /** Sprache der Oberfläche für diese Person */
      uiLanguage: z.enum(UI_LANGUAGES).optional(),
    })
    .superRefine((v, c) => {
      if (v.invite && v.password !== undefined) c.addIssue({ code: 'custom', path: ['password'], message: 'Bei einer Einladung legt die Person ihr Passwort selbst fest.' });
      if (!v.invite && v.password === undefined) c.addIssue({ code: 'custom', path: ['password'], message: 'Passwort fehlt' });
    });

  type MailResult = { mailSent: true } | { mailSent: false; mailError: string };

  /**
   * Mail an eine Person aus der Benutzerverwaltung. Ein Fehler beim Versand ändert nichts am Konto: Die Antwort meldet ihn
   * mit dem festen (übersetzbaren) Satz, Log und Aktivitätsprotokoll bekommen zusätzlich die Antwort des Mail-Servers.
   */
  async function deliver(req: FastifyRequest, userId: number, mail: OutgoingMail, action: string, summary: (result: string) => string): Promise<MailResult> {
    try {
      await ctx.mail.send(mail);
    } catch (err) {
      // Unerwarteter Fehler (kein Mail-Fehler): Er geht als 500 hinaus – das Konto bzw. der Link besteht dann schon
      if (!(err instanceof MailError)) throw err;
      const reason = `${err.message}${err.detail ? ` (${err.detail})` : ''}`;
      // Der ursprüngliche Fehler (Code und Text) nur ins Log – hilft, wenn der Mail-Server selbst nichts geantwortet hat
      ctx.log.warn({ userId, reason, cause: mailCause(err) }, 'Mail aus der Benutzerverwaltung nicht gesendet');
      ctx.audit(req, action, 'user', userId, summary(`nicht gesendet: ${reason}`));
      return { mailSent: false, mailError: err.message };
    }
    ctx.audit(req, action, 'user', userId, summary('gesendet'));
    return { mailSent: true };
  }

  /**
   * Nach dem Versand eines neuen Links: Ist die Mail hinaus, gelten ältere Links derselben Art nicht mehr; sonst
   * verschwindet der neue, und der zuletzt geschickte gilt weiter.
   */
  const settleLink = (token: string, result: MailResult) => (result.mailSent ? voidOlderLinks(db, token) : dropLink(db, token));

  type MailTarget = { id: number; email: string; name: string; is_active: number; ui_language: string | null };

  /** Sprache: die der Person, sonst die des Admins, der die Mail auslöst */
  const langFor = (auth: AuthContext, user: MailTarget) => mailLangOf(user.ui_language, mailLangOf(auth.user.uiLanguage));

  /** Einladung mit Link `<basis>/admin/invite#token=…` – die Adresse kommt aus der Konfiguration, nie aus der Anfrage */
  const sendInvite = (req: FastifyRequest, auth: AuthContext, user: MailTarget, token: string, again: boolean) =>
    deliver(
      req,
      user.id,
      inviteMail({
        lang: langFor(auth, user),
        to: user.email,
        name: user.name,
        siteName: ctx.settings.site().name,
        url: linkUrl(ctx.mail.baseUrl()!, 'invite', token),
        invitedBy: auth.user.name,
        inactive: !user.is_active,
      }),
      'user.invite',
      (result) => `Einladung an ${user.email}${again ? ' erneut' : ''} ${result}`,
    );

  const mailTarget = (id: number) => db.prepare('SELECT id, email, name, is_active, ui_language FROM users WHERE id = ?').get(id) as MailTarget | undefined;

  app.post('/api/admin/users', { preHandler: guard('users.manage') }, async (req) => {
    const auth = authOf(req);
    const input = userInput.parse(req.body);
    assertCanAssign(auth, input.roleIds);
    if (input.invite && !ctx.mail.available()) throw badRequest('Der Mail-Versand ist nicht eingerichtet.');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(input.email)) {
      throw conflict('Diese E-Mail-Adresse wird bereits verwendet.');
    }
    // Eingeladen: ein Platzhalter, der nie passt – das Passwort legt die Person über den Link selbst fest
    const hash = input.password !== undefined ? await hashPassword(input.password) : INVITED_PASSWORD;
    const { id, token } = db.transaction(() => {
      const ts = now();
      const res = db
        .prepare('INSERT INTO users (email, name, password_hash, is_active, ui_language, invited_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.email, input.name, hash, input.isActive ? 1 : 0, input.uiLanguage ?? null, input.invite ? ts : null, ts, ts);
      const userId = Number(res.lastInsertRowid);
      const link = db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)');
      for (const r of new Set(input.roleIds)) link.run(userId, r);
      return { id: userId, token: input.invite ? createLink(db, userId, 'invite', auth.user.id) : null };
    })();
    ctx.audit(req, 'user.create', 'user', id, `Benutzer ${input.email} angelegt${token ? ' und eingeladen' : ''}`);
    if (!token) return { id };
    // Schlägt der Versand fehl, bleibt das Konto: Die Einladung lässt sich erneut senden. Ältere Links gibt es hier
    // nicht – der neue bleibt also stehen, damit die Liste die Einladung als offen zeigt (erneut senden ersetzt ihn)
    const target = { id, email: input.email, name: input.name, is_active: input.isActive ? 1 : 0, ui_language: input.uiLanguage ?? null };
    return { id, ...(await sendInvite(req, auth, target, token, false)) };
  });

  /** Einladung erneut senden – nur, solange die Person weder Passwort noch Passkey hat (der Link fragt keinen Passkey ab) */
  app.post('/api/admin/users/:id/invite', { preHandler: guard('users.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const user = mailTarget(id);
    if (!user) throw notFound('Benutzer nicht gefunden.');
    assertCanManageUser(auth, id);
    if (!ctx.mail.available()) throw badRequest('Der Mail-Versand ist nicht eingerichtet.');
    if (!stillInvited(db, id)) throw conflict('Diese Person hat schon ein Passwort – sende ihr stattdessen einen Link zum Zurücksetzen.');
    const token = createLink(db, id, 'invite', auth.user.id);
    const result = await sendInvite(req, auth, user, token, true);
    settleLink(token, result);
    return { ok: true, ...result };
  });

  /** Link zum Zurücksetzen per Mail – statt das Passwort selbst festzulegen. Dieselben Prüfungen wie beim Ändern. */
  app.post('/api/admin/users/:id/reset-link', { preHandler: guard('users.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const user = mailTarget(id);
    if (!user) throw notFound('Benutzer nicht gefunden.');
    assertCanManageUser(auth, id);
    if (id === auth.user.id) throw badRequest('Dein eigenes Passwort änderst du im Profil – mit deinem aktuellen Passwort.');
    if (!ctx.mail.available()) throw badRequest('Der Mail-Versand ist nicht eingerichtet.');
    // Dieselbe Regel wie beim erneuten Einladen, nur umgekehrt: Jedes Konto bekommt genau eins von beiden
    if (stillInvited(db, id)) throw conflict('Diese Person hat die Einladung noch nicht angenommen – sende ihr stattdessen die Einladung erneut.');
    // Wie bei „Passwort vergessen“ ohne Urheber am Link – wer ihn ausgelöst hat, steht im Aktivitätsprotokoll
    const token = createLink(db, id, 'reset', null);
    const mail = resetMail({
      lang: langFor(auth, user),
      to: user.email,
      name: user.name,
      siteName: ctx.settings.site().name,
      url: linkUrl(ctx.mail.baseUrl()!, 'reset', token),
    });
    const result = await deliver(req, id, mail, 'user.reset-link', (r) => `Link zum Zurücksetzen des Passworts an ${user.email} ${r}`);
    settleLink(token, result);
    return { ok: true, ...result };
  });

  // Ohne Defaults: fehlende Felder bleiben unverändert (statt Rollen zu leeren / zu reaktivieren)
  const userPatch = z.object({
    name: z.string().trim().min(1, 'Name fehlt').max(120).optional(),
    email: emailSchema.optional(),
    password: passwordSchema.optional(),
    roleIds: z.array(z.number().int().positive()).max(50).optional(),
    isActive: z.boolean().optional(),
    uiLanguage: z.enum(UI_LANGUAGES).optional(),
  });

  app.patch('/api/admin/users/:id', { preHandler: guard('users.manage') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const input = userPatch.parse(req.body);
    const current = db.prepare('SELECT email FROM users WHERE id = ?').get(id) as { email: string } | undefined;
    if (!current) throw notFound('Benutzer nicht gefunden.');
    assertCanManageUser(auth, id);
    if (input.roleIds) assertCanAssign(auth, input.roleIds);
    if (id === auth.user.id && input.isActive === false) throw badRequest('Du kannst dich nicht selbst deaktivieren.');
    // Sonst ließe sich die Abfrage des aktuellen Passworts umgehen (z. B. mit einer gekaperten Sitzung)
    if (id === auth.user.id && input.password) throw badRequest('Dein eigenes Passwort änderst du im Profil – mit deinem aktuellen Passwort.');
    if (id === auth.user.id && input.email && input.email.toLowerCase() !== auth.user.email.toLowerCase()) {
      throw badRequest('Deine eigene E-Mail-Adresse änderst du im Profil – mit deinem aktuellen Passwort.');
    }
    if (input.email && db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(input.email, id)) {
      throw conflict('Diese E-Mail-Adresse wird bereits verwendet.');
    }
    const hash = input.password ? await hashPassword(input.password) : null;
    const emailChanged = input.email !== undefined && input.email !== current.email.toLowerCase();

    db.transaction(() => {
      // Noch einmal: Während das Passwort gerechnet wurde, kann das Konto mehr Rechte bekommen haben
      assertCanManageUser(auth, id);
      if (input.roleIds) assertCanAssign(auth, input.roleIds);
      const sets: string[] = ['updated_at = ?'];
      const params: unknown[] = [now()];
      if (input.name !== undefined) sets.push('name = ?'), params.push(input.name);
      if (input.email !== undefined) sets.push('email = ?'), params.push(input.email);
      if (input.isActive !== undefined) sets.push('is_active = ?'), params.push(input.isActive ? 1 : 0);
      if (input.uiLanguage !== undefined) sets.push('ui_language = ?'), params.push(input.uiLanguage);
      // Ein Passwort vom Admin beendet auch eine offene Einladung: Das Konto ist danach ein ganz normales
      if (hash) sets.push('password_hash = ?, failed_logins = 0, locked_until = NULL, invited_at = NULL'), params.push(hash);
      db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
      // Neues Passwort oder neue Adresse: Offene Links (Zurücksetzen, Einladung) setzen nichts mehr –
      // sonst könnte, wer die alte Adresse liest, das Passwort noch festlegen
      if (hash || emailChanged) voidLinks(db, id);
      if (input.roleIds) {
        db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(id);
        const link = db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)');
        for (const r of new Set(input.roleIds)) link.run(id, r);
      }
      if (activeAdminCount() === 0) throw conflict('Es muss mindestens ein aktiver Administrator übrig bleiben.');
    })();

    if (hash) ctx.loginGuard.clear(id);
    if (hash || input.isActive === false) destroyUserSessions(db, id, id === auth.user.id ? auth.sessionId : undefined);
    const revokedTokens = hash ? revokeUserTokens(db, id) : 0;
    ctx.audit(req, 'user.update', 'user', id, `Benutzer #${id} geändert${revokedTokens ? ` (${revokedTokens} Agent-/Preview-Tokens widerrufen)` : ''}`);
    return { ok: true, revokedTokens };
  });

  app.post('/api/admin/users/:id/unlock', { preHandler: guard('users.manage') }, async (req) => {
    const id = parseId(req);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw notFound('Benutzer nicht gefunden.');
    assertCanManageUser(authOf(req), id);
    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(id);
    ctx.loginGuard.clear(id);
    ctx.audit(req, 'user.unlock', 'user', id, `Benutzer #${id} entsperrt`);
    return { ok: true };
  });

  /** Gerät verloren: Authenticator-App und Passkeys eines Kontos entfernen – danach gilt wieder nur das Passwort */
  app.post('/api/admin/users/:id/reset-security', { preHandler: guard('users.manage') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw notFound('Benutzer nicht gefunden.');
    if (id === auth.user.id) throw badRequest('Deinen eigenen Anmeldeschutz änderst du im Profil – mit deinem aktuellen Passwort.');
    assertCanManageUser(auth, id);
    db.transaction(() => {
      db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]', updated_at = ? WHERE id = ?").run(now(), id);
      db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(id);
    })();
    destroyUserSessions(db, id);
    const revokedTokens = revokeUserTokens(db, id);
    ctx.audit(req, 'user.reset-security', 'user', id, `Anmeldeschutz von Benutzer #${id} zurückgesetzt (Authenticator-App, Passkeys und ${revokedTokens} Agent-/Preview-Tokens entfernt)`);
    return { ok: true, revokedTokens };
  });

  app.delete('/api/admin/users/:id', { preHandler: guard('users.manage') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    if (id === auth.user.id) throw badRequest('Du kannst dich nicht selbst löschen.');
    const user = db.prepare('SELECT email FROM users WHERE id = ?').get(id) as { email: string } | undefined;
    if (!user) throw notFound('Benutzer nicht gefunden.');
    assertCanManageUser(auth, id);
    db.transaction(() => {
      // Agenten- und Vorschau-Tokens handeln als diese Person – ohne sie blieben sie herrenlos zurück
      revokeUserTokens(db, id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      if (activeAdminCount() === 0) throw conflict('Es muss mindestens ein aktiver Administrator übrig bleiben.');
    })();
    ctx.audit(req, 'user.delete', 'user', id, `Benutzer ${user.email} gelöscht`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Rollen

  app.get('/api/admin/permissions', { preHandler: guard() }, async () => ctx.permissions.list());

  app.get('/api/admin/roles', { preHandler: guard() }, async (req) => {
    const auth = authOf(req);
    if (!auth.can('roles.manage') && !auth.can('users.manage')) throw forbidden();
    const counts = new Map(
      (db.prepare('SELECT role_id, COUNT(*) AS c FROM user_roles GROUP BY role_id').all() as { role_id: number; c: number }[]).map(
        (r) => [r.role_id, r.c],
      ),
    );
    return (db.prepare('SELECT * FROM roles ORDER BY is_system DESC, name COLLATE NOCASE').all() as RoleRow[]).map((r) =>
      roleOut(r, counts.get(r.id) ?? 0),
    );
  });

  const roleInput = z.object({
    name: z.string().trim().min(1, 'Name fehlt').max(60),
    description: z.string().trim().max(300).default(''),
    permissions: z.array(z.string().max(120)).max(200),
    pageMounts: z.array(z.number().int().positive()).max(50).default([]),
  });

  /**
   * Seitenbereiche prüfen: existieren, und eingeschränkte Benutzer können niemandem mehr geben als sich selbst.
   * `kept`: Bereiche, die die Rolle schon hat. Liegt deren Seite im Papierkorb, bleibt der Eintrag erlaubt – sonst ließe
   * sich die Rolle nicht mehr speichern, und wer den Eintrag entfernt, machte sie still zum ganzen Seitenbaum.
   */
  const validateMounts = (auth: AuthContext, mounts: number[], kept: number[] = []) => {
    const unique = [...new Set(mounts)];
    for (const id of unique) if (!kept.includes(id) && !ctx.pages.exists(id)) throw badRequest(`Seite #${id} existiert nicht.`);
    const own = auth.user.pageMounts;
    if (own !== null) {
      if (unique.length === 0) throw forbidden('Du kannst keine Rolle ohne Seitenbereich vergeben – du bist selbst eingeschränkt.');
      if (unique.some((id) => !ctx.pages.isWithin(id, own))) throw forbidden('Seitenbereiche müssen innerhalb deines eigenen Bereichs liegen.');
    }
    return unique;
  };

  const validatePermissions = (auth: AuthContext, permissions: string[]) => {
    const unique = [...new Set(permissions)];
    const unknown = unique.filter((p) => !ctx.permissions.has(p));
    if (unknown.length) throw badRequest(`Unbekannte Berechtigung: ${unknown.join(', ')}`);
    assertCanGrant(auth, unique);
    return unique.sort();
  };

  app.post('/api/admin/roles', { preHandler: guard('roles.manage') }, async (req) => {
    const auth = authOf(req);
    const input = roleInput.parse(req.body);
    const permissions = validatePermissions(auth, input.permissions);
    if (db.prepare('SELECT 1 FROM roles WHERE name = ?').get(input.name)) throw conflict('Diese Rolle existiert bereits.');
    const mounts = validateMounts(auth, input.pageMounts);
    const ts = now();
    const res = db
      .prepare('INSERT INTO roles (name, description, permissions, page_mounts, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)')
      .run(input.name, input.description, JSON.stringify(permissions), JSON.stringify(mounts), ts, ts);
    ctx.audit(req, 'role.create', 'role', Number(res.lastInsertRowid), `Rolle ${input.name} angelegt`);
    return { id: Number(res.lastInsertRowid) };
  });

  app.patch('/api/admin/roles/:id', { preHandler: guard('roles.manage') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(id) as RoleRow | undefined;
    if (!role) throw notFound('Rolle nicht gefunden.');
    const input = roleInput.parse(req.body);
    // Die Administrator-Rolle behält immer alle Rechte.
    const permissions = role.is_system ? [ALL] : validatePermissions(auth, input.permissions);
    assertCanGrant(auth, parseJson<string[]>(role.permissions, []));
    assertWithinOwnArea(auth, [role]);
    assertCanManageHolders(auth, id);
    if (db.prepare('SELECT 1 FROM roles WHERE name = ? AND id != ?').get(input.name, id)) throw conflict('Diese Rolle existiert bereits.');
    const mounts = role.is_system ? [] : validateMounts(auth, input.pageMounts, parseJson<number[]>(role.page_mounts, []));
    db.transaction(() => {
      db.prepare('UPDATE roles SET name = ?, description = ?, permissions = ?, page_mounts = ?, updated_at = ? WHERE id = ?').run(
        input.name,
        input.description,
        JSON.stringify(permissions),
        JSON.stringify(mounts),
        now(),
        id,
      );
      assertHoldersStayWithinOwnArea(auth, holdersOf(id));
    })();
    ctx.audit(req, 'role.update', 'role', id, `Rolle ${input.name} geändert`);
    return { ok: true };
  });

  app.delete('/api/admin/roles/:id', { preHandler: guard('roles.manage') }, async (req) => {
    const auth = authOf(req);
    const id = parseId(req);
    const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(id) as RoleRow | undefined;
    if (!role) throw notFound('Rolle nicht gefunden.');
    if (role.is_system) throw conflict('Die Administrator-Rolle kann nicht gelöscht werden.');
    assertCanGrant(auth, parseJson<string[]>(role.permissions, []));
    assertWithinOwnArea(auth, [role]);
    assertCanManageHolders(auth, id);
    db.transaction(() => {
      const holders = holdersOf(id);
      db.prepare('DELETE FROM roles WHERE id = ?').run(id);
      assertHoldersStayWithinOwnArea(auth, holders);
    })();
    ctx.audit(req, 'role.delete', 'role', id, `Rolle ${role.name} gelöscht`);
    return { ok: true };
  });
}
