import { clientNetwork } from '../lib/net';

/**
 * Bremse für Passwort-Raten – so, dass sie sich nicht gegen das Konto selbst wenden lässt.
 *
 * Früher sperrten fünf Fehlversuche das ganze Konto: Wer die E-Mail-Adresse kannte, konnte damit jeden aussperren,
 * auch den letzten Administrator. Jetzt gilt:
 *  - Pro Konto und Absender (IPv4-Adresse bzw. IPv6-/64-Netz): nach 5 Fehlversuchen 15 Minuten Pause – nur für diesen Absender.
 *  - Pro Konto und IPv6-/48-Netz: Ein Anschluss bekommt oft viele /64-Netze (ein /56 sind 256 davon). Nach 20 Fehlversuchen
 *    aus demselben /48 pausiert deshalb das ganze /48 – wieder nur für diesen Absender.
 *  - Pro Konto insgesamt: erst nach 50 Fehlversuchen in 15 Minuten, die aus mindestens 10 verschiedenen Netzen kommen
 *    (IPv4-Adressen bzw. IPv6-/48-Netzen), wird das Konto für alle gesperrt. Das begrenzt verteiltes Raten, lässt sich
 *    aber nicht von einem einzelnen Anschluss auslösen – auch nicht mit IPv6.
 * Die Zähler leben im Speicher dieses Servers (nach einem Neustart beginnen sie von vorn).
 */
const WINDOW_MS = 15 * 60_000;
export const MAX_PER_SOURCE = 5;
export const MAX_PER_NETWORK = 20;
export const MAX_PER_ACCOUNT = 50;
export const MIN_NETWORKS_FOR_LOCK = 10;

/** Absender eines Versuchs: `key` für die Pause (IPv4-Adresse bzw. IPv6-/64), `network` das größere Netz (IPv6-/48; bei IPv4 dieselbe Adresse) */
export interface Sender {
  key: string;
  network: string;
}

interface Entry {
  count: number;
  resetAt: number;
  blockedUntil: number;
  /** Passwort-Hash zum Zeitpunkt der Fehlversuche: Wird das Passwort neu gesetzt, gelten sie nicht mehr */
  hash: string;
}

export class LoginGuard {
  /** Absender, der nicht für eine IP steht (Abfrage des aktuellen Passworts im Profil) */
  static readonly CURRENT_PASSWORD: Sender = { key: '#aktuelles-passwort', network: '#aktuelles-passwort' };
  private readonly sources = new Map<string, Entry>();
  private readonly accounts = new Map<number, { count: number; resetAt: number; networks: Set<string> }>();

  static source(ip: string): Sender {
    return { key: clientNetwork(ip), network: clientNetwork(ip, 48) };
  }

  /** Zähler, die ein Absender trifft: immer der eigene, bei IPv6 zusätzlich der seines /48-Netzes */
  private static keys(from: Sender): { key: string; max: number }[] {
    return from.network === from.key ? [{ key: from.key, max: MAX_PER_SOURCE }] : [{ key: from.key, max: MAX_PER_SOURCE }, { key: from.network, max: MAX_PER_NETWORK }];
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

  /** Muss dieser Absender (oder sein Netz) für dieses Konto gerade pausieren? */
  blocked(userId: number, from: Sender, hash: string): boolean {
    const now = Date.now();
    return LoginGuard.keys(from).some(({ key }) => (this.entry(userId, key, hash)?.blockedUntil ?? 0) > now);
  }

  /** Fehlversuch zählen. `lockAccount`: Jetzt soll das ganze Konto gesperrt werden (viele Netze). */
  fail(userId: number, from: Sender, hash: string, countForAccount = true): { blocked: boolean; lockAccount: boolean } {
    const now = Date.now();
    if (this.sources.size > 20_000) for (const [k, v] of this.sources) if (v.resetAt < now && v.blockedUntil < now) this.sources.delete(k);
    let blocked = false;
    for (const { key, max } of LoginGuard.keys(from)) {
      let e = this.entry(userId, key, hash);
      if (!e) {
        e = { count: 0, resetAt: now + WINDOW_MS, blockedUntil: 0, hash };
        this.sources.set(`${userId}|${key}`, e);
      }
      if (++e.count >= max) {
        e.count = 0;
        e.resetAt = now + WINDOW_MS;
        e.blockedUntil = now + WINDOW_MS;
        blocked = true;
      }
    }
    let lockAccount = false;
    if (countForAccount) {
      let a = this.accounts.get(userId);
      if (!a || a.resetAt < now) {
        a = { count: 0, resetAt: now + WINDOW_MS, networks: new Set() };
        this.accounts.set(userId, a);
      }
      a.count++;
      if (a.networks.size < MIN_NETWORKS_FOR_LOCK) a.networks.add(from.network);
      // Viele Fehlversuche aus wenigen Netzen bremsen nur diese Netze (siehe oben) – gesperrt wird erst bei vielen Netzen
      if (a.count >= MAX_PER_ACCOUNT && a.networks.size >= MIN_NETWORKS_FOR_LOCK) {
        this.accounts.delete(userId);
        lockAccount = true;
      }
    }
    return { blocked, lockAccount };
  }

  success(userId: number, from: Sender) {
    for (const { key } of LoginGuard.keys(from)) this.sources.delete(`${userId}|${key}`);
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
      if (e.blockedUntil > now && !key.endsWith(`|${LoginGuard.CURRENT_PASSWORD.key}`)) out.add(Number(key.slice(0, key.indexOf('|'))));
    }
    return out;
  }
}
