import type { DB } from '../db/connection';
import { now, parseJson } from '../db/connection';
import { randomToken, sha256 } from '../lib/crypto';
import { grants } from './permissions';

/**
 * Cookies gelten pro Host, nicht pro Port. Damit sich mehrere Instanzen auf localhost
 * (z. B. Dev + Vorschau) nicht gegenseitig abmelden, enthält der Name den Port.
 */
export const SESSION_COOKIE = process.env.ELYSIUM_COOKIE_NAME || `elysium_session_${process.env.PORT ?? 4000}`;
const IDLE_MS = 12 * 60 * 60 * 1000; // 12 h Inaktivität
const ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000; // spätestens nach 7 Tagen neu anmelden
const TOUCH_MS = 5 * 60 * 1000;

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  roles: { id: number; name: string }[];
  permissions: string[];
  /** Erlaubte Teilbäume des Seitenbaums; null = ganzer Baum */
  pageMounts: number[] | null;
  /** Sprache der Oberfläche, die diese Person gewählt hat (Kürzel); null = Standard (Deutsch) */
  uiLanguage: string | null;
  /** Führungen durch die Oberfläche: werden sie angeboten, und welche hat diese Person schon gesehen */
  tours: UserTours;
}

export interface UserTours {
  offers: boolean;
  seen: string[];
}
/** Kennung einer Führung (z. B. „pages“, „content-type“) */
export const TOUR_ID = /^[a-z][a-z0-9-]{0,39}$/;
/** So viele gesehene Führungen merkt sich ein Konto höchstens – die ältesten fallen heraus */
export const MAX_SEEN_TOURS = 60;

/** Gespeicherten Stand lesen; Kaputtes oder Unbekanntes zählt als „noch nichts gesehen, Angebote an“ */
export function parseTours(raw: string | null): UserTours {
  const v = parseJson<{ offers?: unknown; seen?: unknown }>(raw ?? '', {});
  const seen = Array.isArray(v?.seen) ? v.seen.filter((id): id is string => typeof id === 'string' && TOUR_ID.test(id)) : [];
  return { offers: v?.offers !== false, seen: [...new Set(seen)].slice(-MAX_SEEN_TOURS) };
}

/** Sprachen, in denen es die Oberfläche gibt */
export const UI_LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'nl', 'zh', 'ja'] as const;

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
  can(permission: string): boolean;
  /** Gesetzt, wenn nicht die Person selbst handelt, sondern ein KI-Agent mit ihrem Agent-Token (MCP) */
  agent?: { tokenId: number; name: string };
}

/** Seitenbereich, den eine Kombination von Rollen ergibt – `null` heißt: ganze Website */
export function effectiveMounts(roles: { permissions: string; page_mounts: string }[]): number[] | null {
  // Eingeschränkt ist nur, wer Seitenrechte ausschließlich über Rollen mit Mounts bekommt.
  const pageRoles = roles.filter((r) => parseJson<string[]>(r.permissions, []).some((p) => p === '*' || p.startsWith('pages.')));
  // Ohne jedes Seitenrecht zählen die Bereiche aller Rollen: Auch Extensions (z. B. Einsendungen von Formularen)
  // richten sich danach – sonst sähe jemand mit „nur Formulare, nur Bereich A“ die Einsendungen aller Seiten.
  const scoped = pageRoles.length > 0 ? pageRoles : roles.filter((r) => parseJson<number[]>(r.page_mounts, []).length > 0);
  const restricted = scoped.length > 0 && scoped.every((r) => parseJson<number[]>(r.page_mounts, []).length > 0);
  return restricted ? [...new Set(scoped.flatMap((r) => parseJson<number[]>(r.page_mounts, [])))] : null;
}

export function loadAuthUser(db: DB, userId: number): AuthUser | null {
  const user = db.prepare('SELECT id, email, name, is_active, ui_language, tours FROM users WHERE id = ?').get(userId) as
    | { id: number; email: string; name: string; is_active: number; ui_language: string | null; tours: string | null }
    | undefined;
  if (!user || !user.is_active) return null;
  const roles = db
    .prepare(
      'SELECT r.id, r.name, r.permissions, r.page_mounts FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ? ORDER BY r.name',
    )
    .all(userId) as { id: number; name: string; permissions: string; page_mounts: string }[];
  const permissions = new Set<string>();
  for (const r of roles) for (const p of parseJson<string[]>(r.permissions, [])) permissions.add(p);
  const pageMounts = effectiveMounts(roles);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roles: roles.map((r) => ({ id: r.id, name: r.name })),
    permissions: [...permissions].sort(),
    pageMounts,
    uiLanguage: user.ui_language,
    tours: parseTours(user.tours),
  };
}

export function createSession(db: DB, userId: number, ip: string | null, userAgent: string | null): string {
  const token = randomToken(32);
  const ts = now();
  db.prepare(
    'INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(sha256(token), userId, ts, ts, new Date(Date.now() + ABSOLUTE_MS).toISOString(), ip, userAgent?.slice(0, 300) ?? null);
  // Aufräumen abgelaufener Sessions bei Gelegenheit
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(ts);
  return token;
}

export function resolveSession(db: DB, token: string): AuthContext | null {
  if (!token || token.length > 100) return null;
  const id = sha256(token);
  const session = db.prepare('SELECT id, user_id, last_seen_at, expires_at FROM sessions WHERE id = ?').get(id) as
    | { id: string; user_id: number; last_seen_at: string; expires_at: string }
    | undefined;
  if (!session) return null;
  const t = Date.now();
  if (Date.parse(session.expires_at) < t || Date.parse(session.last_seen_at) + IDLE_MS < t) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return null;
  }
  const user = loadAuthUser(db, session.user_id);
  if (!user) return null;
  if (Date.parse(session.last_seen_at) + TOUCH_MS < t) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now(), id);
  }
  return {
    user,
    sessionId: id,
    can: (permission) => grants(user.permissions, permission),
  };
}

export function destroySession(db: DB, token: string) {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token));
}

export function destroyUserSessions(db: DB, userId: number, exceptSessionId?: string) {
  if (exceptSessionId) db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, exceptSessionId);
  else db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

/**
 * Agent- und Preview-Tokens eines Kontos widerrufen – beim Passwortwechsel, beim Neusetzen des Passworts, beim
 * Zurücksetzen des Anmeldeschutzes, beim Einschalten der Authenticator-App und beim Entfernen eines Passkeys. Sonst überlebte ein Token, den jemand mit einer gekaperten Sitzung angelegt hat,
 * jeden Schritt, mit dem man das Konto zurückholt. Delivery-Tokens bleiben: Sie zeigen nur Veröffentlichtes (was die
 * Website ohnehin zeigt) und stecken meist in der Website selbst – sie zu widerrufen, nähme die Website offline.
 * Gibt die Zahl der widerrufenen Tokens zurück.
 */
export function revokeUserTokens(db: DB, userId: number): number {
  return db.prepare("DELETE FROM api_tokens WHERE created_by = ? AND scope IN ('mcp', 'mcp-read', 'preview')").run(userId).changes;
}
