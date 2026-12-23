import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { randomToken, sha256 } from '../lib/crypto';

/**
 * Einmal-Links aus Mails: Passwort zurücksetzen (`reset`) und Einladung (`invite`).
 * Gespeichert wird nur der SHA-256 des Tokens – wer die Datenbank liest, kann damit keinen Link bauen.
 */
export type LinkKind = 'reset' | 'invite';

/** Gültigkeit: Zurücksetzen eine Stunde, Einladung 7 Tage */
export const LINK_LIFETIME_MS: Record<LinkKind, number> = { reset: 60 * 60_000, invite: 7 * 24 * 60 * 60_000 };
/**
 * Adresse für die Mail: `<basis>/admin/reset#token=…` bzw. `/admin/invite#token=…`. Das Token steht hinter „#“ – der
 * Browser schickt es nie an den Server (Log, Proxy) und nie als Referer; die Seite liest es selbst und schickt es im
 * Inhalt einer POST-Anfrage. Links aus älteren Mails (`?token=…`) nimmt die Seite weiter an.
 */
export function linkUrl(base: string, kind: LinkKind, token: string): string {
  return `${base}/admin/${kind}#token=${token}`;
}

/** Platzhalter im Passwort-Feld eingeladener Konten – kein scrypt-Hash, passt also nie */
export const INVITED_PASSWORD = '!invited';

/**
 * Noch eingeladen: Einladung offen, kein Passwort und keine Passkeys. Nur dann darf ein Einladungs-Link ein Passwort
 * setzen – er fragt keinen Passkey ab und darf so nie ein Konto übernehmen, das schon eine Anmeldung hat.
 */
export function stillInvited(db: DB, userId: number): boolean {
  return !!db
    .prepare('SELECT 1 FROM users u WHERE u.id = ? AND u.invited_at IS NOT NULL AND u.password_hash = ? AND NOT EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = u.id)')
    .get(userId, INVITED_PASSWORD);
}

/** Abgelaufene und benutzte Links bleiben so lange stehen (z. B. für „Einladung abgelaufen“), dann werden sie gelöscht */
const KEEP_MS = 30 * 24 * 60 * 60_000;

export interface FoundLink {
  id: number;
  userId: number;
  kind: LinkKind;
  expiresAt: string;
}

/**
 * Neuer Link – ältere offene Links derselben Art gelten weiter, bis die Mail mit dem neuen hinaus ist: Danach ruft der
 * Aufrufer `voidOlderLinks` auf, schlägt der Versand fehl `dropLink`. So nimmt eine fehlgeschlagene Mail niemandem den
 * Link, den er schon hat. Gibt das Token zurück (nur für die Mail).
 */
export function createLink(db: DB, userId: number, kind: LinkKind, createdBy: number | null): string {
  const token = randomToken(32);
  const t = Date.now();
  db.transaction(() => {
    // Aufräumen bei Gelegenheit, wie bei abgelaufenen Sitzungen
    const old = new Date(t - KEEP_MS).toISOString();
    db.prepare('DELETE FROM auth_links WHERE expires_at < ? OR used_at < ?').run(old, old);
    db.prepare('INSERT INTO auth_links (user_id, kind, token_hash, created_at, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(
      userId,
      kind,
      sha256(token),
      new Date(t).toISOString(),
      new Date(t + LINK_LIFETIME_MS[kind]).toISOString(),
      createdBy,
    );
  })();
  return token;
}

/**
 * Die Mail mit diesem Link ist hinaus: Ältere offene Links derselben Art für diese Person gelten nicht mehr. Nur ältere –
 * zwei gleichzeitige Anfragen machen so nicht gegenseitig ihre Links ungültig, der neueste bleibt.
 */
export function voidOlderLinks(db: DB, token: string): void {
  const link = db.prepare('SELECT id, user_id, kind FROM auth_links WHERE token_hash = ?').get(sha256(token)) as { id: number; user_id: number; kind: string } | undefined;
  if (!link) return;
  db.prepare('UPDATE auth_links SET used_at = ? WHERE used_at IS NULL AND user_id = ? AND kind = ? AND id < ?').run(now(), link.user_id, link.kind, link.id);
}

/** Die Mail mit diesem Link ging nicht hinaus: Er verschwindet wieder, ältere Links gelten weiter */
export function dropLink(db: DB, token: string): void {
  db.prepare('DELETE FROM auth_links WHERE token_hash = ?').run(sha256(token));
}

/** Nur Links, die noch nicht benutzt und nicht abgelaufen sind */
export function findLink(db: DB, token: string): FoundLink | null {
  if (!token || token.length > 200) return null;
  const row = db.prepare('SELECT id, user_id, kind, expires_at FROM auth_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?').get(sha256(token), now()) as
    | { id: number; user_id: number; kind: LinkKind; expires_at: string }
    | undefined;
  return row ? { id: row.id, userId: row.user_id, kind: row.kind, expiresAt: row.expires_at } : null;
}

/** Link verbrauchen – true nur für genau den einen Aufruf, der ihn als Erster benutzt (doppelter Klick, zwei Tabs) */
export function useLink(db: DB, id: number): boolean {
  return db.prepare('UPDATE auth_links SET used_at = ? WHERE id = ? AND used_at IS NULL').run(now(), id).changes === 1;
}

/** Offene Links einer Person ungültig machen – alle oder nur eine Art */
export function voidLinks(db: DB, userId: number, kind?: LinkKind): void {
  if (kind) db.prepare('UPDATE auth_links SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL').run(now(), userId, kind);
  else db.prepare('UPDATE auth_links SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(now(), userId);
}
