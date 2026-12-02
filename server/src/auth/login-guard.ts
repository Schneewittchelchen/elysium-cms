import { clientNetwork } from '../lib/net';

/**
 * Bremse für Passwort-Raten – so, dass sie sich nicht gegen das Konto selbst wenden lässt.
 *
 * Früher sperrten fünf Fehlversuche das ganze Konto: Wer die E-Mail-Adresse kannte, konnte damit jeden aussperren,
 * auch den letzten Administrator. Jetzt gilt:
 *  - Pro Konto und Absender (IPv4-Adresse bzw. IPv6-/64-Netz): nach 5 Fehlversuchen 15 Minuten Pause – nur für diesen Absender.
 *  - Pro Konto insgesamt: erst nach 50 Fehlversuchen in 15 Minuten (also von vielen Absendern) wird das Konto für alle
 *    gesperrt. Das begrenzt verteiltes Raten, lässt sich aber nicht mehr von einem einzelnen Rechner auslösen.
 * Die Zähler leben im Speicher dieses Servers (nach einem Neustart beginnen sie von vorn).
 */
const WINDOW_MS = 15 * 60_000;
export const MAX_PER_SOURCE = 5;
export const MAX_PER_ACCOUNT = 50;

interface Entry {
  count: number;
  resetAt: number;
  blockedUntil: number;
  /** Passwort-Hash zum Zeitpunkt der Fehlversuche: Wird das Passwort neu gesetzt, gelten sie nicht mehr */
  hash: string;
}

export class LoginGuard {
  /** Absender, der nicht für eine IP steht (Abfrage des aktuellen Passworts im Profil) */
  static readonly CURRENT_PASSWORD = '#aktuelles-passwort';
  private readonly sources = new Map<string, Entry>();
  private readonly accounts = new Map<number, { count: number; resetAt: number }>();

  static source(ip: string): string {
    return clientNetwork(ip);
  }

  private entry(userId: number, source: string, hash: string): Entry | undefined {
    const key = `${userId}|${source}`;
    const e = this.sources.get(key);
    if (!e) return undefined;
    const now = Date.now();
    if (e.hash !== hash || (e.resetAt < now && e.blockedUntil < now)) {
      this.sources.delete(key);
      return undefined;
    }
    return e;
  }

  /** Muss dieser Absender für dieses Konto gerade pausieren? */
  blocked(userId: number, source: string, hash: string): boolean {
    const e = this.entry(userId, source, hash);
    return !!e && e.blockedUntil > Date.now();
  }

  /** Fehlversuch zählen. `lockAccount`: Jetzt soll das ganze Konto gesperrt werden (viele Absender). */
  fail(userId: number, source: string, hash: string, countForAccount = true): { blocked: boolean; lockAccount: boolean } {
    const now = Date.now();
    if (this.sources.size > 20_000) for (const [k, v] of this.sources) if (v.resetAt < now && v.blockedUntil < now) this.sources.delete(k);
    let e = this.entry(userId, source, hash);
    if (!e) {
      e = { count: 0, resetAt: now + WINDOW_MS, blockedUntil: 0, hash };
      this.sources.set(`${userId}|${source}`, e);
    }
    let blocked = false;
    if (++e.count >= MAX_PER_SOURCE) {
      e.count = 0;
      e.resetAt = now + WINDOW_MS;
      e.blockedUntil = now + WINDOW_MS;
      blocked = true;
    }
    let lockAccount = false;
    if (countForAccount) {
      let a = this.accounts.get(userId);
      if (!a || a.resetAt < now) {
        a = { count: 0, resetAt: now + WINDOW_MS };
        this.accounts.set(userId, a);
      }
      if (++a.count >= MAX_PER_ACCOUNT) {
        this.accounts.delete(userId);
        lockAccount = true;
      }
    }
    return { blocked, lockAccount };
  }

  success(userId: number, source: string) {
    this.sources.delete(`${userId}|${source}`);
  }

  /** Alles zu einem Konto vergessen (Entsperren, neues Passwort) */
  clear(userId: number) {
    for (const key of this.sources.keys()) if (key.startsWith(`${userId}|`)) this.sources.delete(key);
    this.accounts.delete(userId);
  }

  /** Konten, bei denen gerade mindestens ein Absender pausieren muss (für die Benutzerliste) */
  blockedUsers(): Set<number> {
    const now = Date.now();
    const out = new Set<number>();
    for (const [key, e] of this.sources) {
      if (e.blockedUntil > now && !key.endsWith(`|${LoginGuard.CURRENT_PASSWORD}`)) out.add(Number(key.slice(0, key.indexOf('|'))));
    }
    return out;
  }
}
