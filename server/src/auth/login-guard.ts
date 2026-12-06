import { clientNetwork } from '../lib/net';

/**
 * Bremse für Passwort-Raten – so, dass sie sich nicht gegen das Konto selbst wenden lässt.
 *
 * Früher sperrten fünf Fehlversuche das ganze Konto: Wer die E-Mail-Adresse kannte, konnte damit jeden aussperren,
 * auch den letzten Administrator. Jetzt gilt:
 *  - Pro Konto und Absender (IPv4-Adresse bzw. IPv6-/64-Netz): nach 5 Fehlversuchen 15 Minuten Pause – nur für diesen Absender.
 *  - Pro Konto und IPv6-/48-Netz: Ein Anschluss bekommt oft viele /64-Netze (ein /56 sind 256 davon). Nach 20 Fehlversuchen
 *    aus demselben /48 pausiert deshalb das ganze /48 – wieder nur für diesen Absender.
 *  - Pro Konto insgesamt: 50 Fehlversuche in 15 Minuten. Kommen sie aus mindestens 10 verschiedenen Netzen
 *    (IPv4-Adressen bzw. IPv6-/48-Netzen), wird das Konto für alle gesperrt. Kommen sie aus weniger Netzen, pausieren
 *    genau diese Netze für dieses Konto 15 Minuten – alle anderen kommen weiter herein. So bleibt es bei höchstens etwa
 *    50 Versuchen je Viertelstunde, auch mit einer Handvoll /48-Netze, und ein einzelner Anschluss sperrt niemanden aus.
 *    Eine erfolgreiche Anmeldung nimmt das eigene Netz wieder heraus (Tippfehler der echten Person zählen dann nicht mit).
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
  /** Fehlversuche je Konto im laufenden Zeitfenster – `networks`: wie viele davon aus welchem Netz kamen */
  private readonly accounts = new Map<number, { count: number; resetAt: number; networks: Map<string, number> }>();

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
        a = { count: 0, resetAt: now + WINDOW_MS, networks: new Map() };
        this.accounts.set(userId, a);
      }
      // Höchstens 50 Einträge: Bei 50 Fehlversuchen beginnt der Zähler ohnehin von vorn
      a.count++;
      a.networks.set(from.network, (a.networks.get(from.network) ?? 0) + 1);
      if (a.count >= MAX_PER_ACCOUNT) {
        this.accounts.delete(userId);
        if (a.networks.size >= MIN_NETWORKS_FOR_LOCK) lockAccount = true;
        else {
          // Wenige Netze: nur diese pausieren (für dieses Konto) – das Budget bleibt bei etwa 50 je Viertelstunde, ohne
          // dass andere ausgesperrt werden. Der Zähler beginnt von vorn: Ein Tippfehler aus einem weiteren Netz sperrt nicht.
          for (const net of a.networks.keys()) {
            const e = this.entry(userId, net, hash) ?? { count: 0, resetAt: 0, blockedUntil: 0, hash };
            Object.assign(e, { count: 0, resetAt: now + WINDOW_MS, blockedUntil: now + WINDOW_MS });
            this.sources.set(`${userId}|${net}`, e);
          }
          blocked = true;
        }
      }
    }
    return { blocked, lockAccount };
  }

  success(userId: number, from: Sender) {
    for (const { key } of LoginGuard.keys(from)) this.sources.delete(`${userId}|${key}`);
    // Wer sich aus diesem Netz richtig angemeldet hat, ist die echte Person: Ihre Tippfehler zählen weder zu den Netzen
    // für die Kontosperre, noch soll ihr Netz mitpausieren, wenn ein Angreifer das Budget aufbraucht.
    const a = this.accounts.get(userId);
    const own = a?.networks.get(from.network);
    if (a && own) {
      a.count -= own;
      a.networks.delete(from.network);
    }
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
