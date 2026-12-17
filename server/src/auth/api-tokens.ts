import type { DB } from '../db/connection';
import { now } from '../db/connection';
import { sha256 } from '../lib/crypto';
import { loadAuthUser } from './session';

/** Ergebnis der Prüfung eines API-Tokens – bei Ablehnung mit dem Grund (für eine passende Meldung) */
export type ApiTokenCheck =
  | { ok: true; id: number; scope: string }
  | { ok: false; reason: 'invalid' | 'preview-owner' | 'agent-owner' };

/**
 * Bearer-Token einer Anfrage prüfen – dieselben Regeln für die Delivery-API und für Extensions (z. B. Formulare auf
 * Websites ohne öffentliche Auslieferung). `null`: Die Anfrage bringt keinen Bearer-Token mit.
 *
 * - Den Token gibt es und er ist nicht abgelaufen.
 * - Preview-Tokens zeigen alle Entwürfe. Sie gelten nur, solange das Konto, das sie angelegt hat, das selbst noch darf:
 *   aktiv, mit dem Recht Seiten zu sehen und ohne Beschränkung auf Seitenbereiche.
 * - Agenten-Tokens (mcp…) handeln als die Person, die sie angelegt hat – ohne aktives Konto gelten sie nicht.
 *
 * Gültige Tokens bekommen „zuletzt verwendet“ – höchstens einmal pro Minute geschrieben, nicht bei jeder Anfrage.
 */
export function checkApiToken(db: DB, header: string | undefined): ApiTokenCheck | null {
  if (!header?.startsWith('Bearer ')) return null;
  const row = db.prepare('SELECT id, scope, expires_at, created_by AS owner FROM api_tokens WHERE token_hash = ?').get(sha256(header.slice(7).trim())) as
    | { id: number; scope: string; expires_at: string | null; owner: number | null }
    | undefined;
  if (!row || (row.expires_at && Date.parse(row.expires_at) < Date.now())) return { ok: false, reason: 'invalid' };
  if (row.scope === 'preview') {
    const owner = row.owner ? loadAuthUser(db, row.owner) : null;
    const maySee = !!owner && owner.pageMounts === null && (owner.permissions.includes('*') || owner.permissions.includes('pages.view'));
    if (!maySee) return { ok: false, reason: 'preview-owner' };
  }
  if (row.scope.startsWith('mcp') && !(row.owner && loadAuthUser(db, row.owner))) return { ok: false, reason: 'agent-owner' };
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)').run(now(), row.id, new Date(Date.now() - 60_000).toISOString());
  return { ok: true, id: row.id, scope: row.scope };
}
