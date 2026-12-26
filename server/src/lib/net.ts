import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/**
 * Schutz vor SSRF: Darf der Server eine Anfrage an diese Adresse schicken? Geprüft wird die aufgelöste IP –
 * nicht der Name –, damit sich das Netz nicht über einen harmlos klingenden Hostnamen erreichen lässt.
 *
 * - Immer gesperrt: Link-local (169.254.0.0/16 – dort liegen u. a. die Metadaten-Dienste von Cloud-Anbietern),
 *   „unspezifiziert“ (0.0.0.0, ::), Multicast und weitere Metadaten-Adressen (192.0.0.0/24, 100.100.100.200, fd00:ec2::/32).
 * - Mit `allowPrivate = false` zusätzlich: Loopback (127.0.0.0/8, ::1) und private Netze (10/8, 172.16/12,
 *   192.168/16, 100.64/10, 198.18/15, fc00::/7, fec0::/10).
 * - IPv6-Schreibweisen, in denen eine IPv4-Adresse steckt (::ffff:…, ::a.b.c.d, 64:ff9b::…, 2002:…), zählen wie
 *   diese IPv4-Adresse.
 */
export type AddressClass = 'public' | 'private' | 'blocked';

function classifyV4(a: number, b: number, c: number, d: number): AddressClass {
  if (a === 0 || a >= 224 || (a === 169 && b === 254)) return 'blocked';
  // 192.0.0.0/24 (Protokoll-Adressen, darunter 192.0.0.192) und 100.100.100.200: weitere Metadaten-Dienste von Cloud-Anbietern
  if ((a === 192 && b === 0 && c === 0) || (a === 100 && b === 100 && c === 100 && d === 200)) return 'blocked';
  if (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19))
  ) {
    return 'private';
  }
  return 'public';
}

/** IPv6-Adresse als acht Zahlen (auch mit „::“ und IPv4-Ende) – null, wenn es keine ist */
export function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]!;
  if (!net.isIPv6(s)) return null;
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const [a, b, c, d] = tail.split('.').map(Number) as [number, number, number, number];
    s = `${s.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length > 1 ? (halves[1] ? halves[1].split(':') : []) : null;
  const parts = rest === null ? head : [...head, ...Array<string>(Math.max(0, 8 - head.length - rest.length)).fill('0'), ...rest];
  if (parts.length !== 8) return null;
  return parts.map((p) => parseInt(p, 16));
}

export function classifyIp(ip: string): AddressClass {
  if (net.isIPv4(ip)) {
    const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number];
    return classifyV4(a, b, c, d);
  }
  const g = ipv6Groups(ip);
  // Keine IP-Adresse: im Zweifel sperren
  if (!g) return 'blocked';
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const embedded = (hi: number, lo: number) => classifyV4(hi >> 8, hi & 255, lo >> 8, lo & 255);
  if (zero(0, 8)) return 'blocked';
  if (zero(0, 7) && g[7] === 1) return 'private'; // ::1
  if (zero(0, 5) && g[5] === 0xffff) return embedded(g[6]!, g[7]!); // ::ffff:a.b.c.d
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return embedded(g[6]!, g[7]!); // ::ffff:0:a.b.c.d
  if (zero(0, 6)) return embedded(g[6]!, g[7]!); // ::a.b.c.d (veraltet, wird aber noch verstanden)
  if (g[0] === 0x64 && g[1] === 0xff9b && (zero(2, 6) || (g[2] === 1 && zero(3, 6)))) return embedded(g[6]!, g[7]!); // NAT64 (auch 64:ff9b:1::/48)
  if (g[0] === 0xfd00 && g[1] === 0x0ec2) return 'blocked'; // Metadaten-Dienst (fd00:ec2::254)
  if (g[0] === 0x2002) return embedded(g[1]!, g[2]!); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return 'blocked'; // Teredo
  if ((g[0]! & 0xff00) === 0xff00) return 'blocked'; // Multicast
  if ((g[0]! & 0xffc0) === 0xfe80) return 'blocked'; // Link-local
  if ((g[0]! & 0xffc0) === 0xfec0) return 'private'; // Site-local (veraltet)
  if ((g[0]! & 0xfe00) === 0xfc00) return 'private'; // fc00::/7
  return 'public';
}

/** Liegt die IP-Adresse auf diesem Rechner selbst (127.0.0.0/8, ::1)? */
function isLoopbackIp(ip: string): boolean {
  if (net.isIPv4(ip)) return ip.startsWith('127.');
  const g = ipv6Groups(ip);
  return !!g && g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
}

/**
 * Lautet die Adresse ausdrücklich auf diesen Rechner („localhost“, 127.x.x.x, [::1])? Nur dann darf eine Anfrage
 * mit `allowPrivate: 'loopback'` dorthin – ein harmlos klingender Name, der auf 127.0.0.1 zeigt, zählt nicht.
 */
export function isLoopbackHost(url: string): boolean {
  if (typeof url !== 'string') return false;
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || (net.isIPv4(host) && host.startsWith('127.')) || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Wohin eine Anfrage darf: `true` auch ins interne Netz, `'loopback'` zusätzlich zu öffentlichen Adressen nur auf
 * diesen Rechner selbst (z. B. ein lokales Sprachmodell), `false` nur öffentliche Adressen. Gesperrte bleiben gesperrt.
 */
export type PrivateAccess = boolean | 'loopback';

/**
 * Absender für Zähler pro Anschluss: IPv4 ganz, bei IPv6 das /64-Netz (ein Anschluss hat davon beliebig viele Adressen).
 * Mit `prefix: 48` das größere Netz, das ein Anschluss oft insgesamt bekommt (viele /64-Netze, als „/48:…“ gekennzeichnet).
 */
export function clientNetwork(address: string, prefix: 64 | 48 = 64): string {
  if (net.isIPv4(address)) return address;
  const g = ipv6Groups(address);
  if (!g) return address;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255].join('.');
  const groups = g.slice(0, prefix / 16).map((x) => x.toString(16)).join(':');
  return prefix === 64 ? groups : `/48:${groups}`;
}

const UNRESOLVABLE = 'Die Adresse lässt sich nicht auflösen.';
const BLOCKED = 'Diese Adresse ist gesperrt (interne Dienste des Servers).';
const PRIVATE = 'Adressen im internen Netz sind nicht erlaubt. Zum Freigeben: ELYSIUM_WEBHOOKS_ALLOW_PRIVATE=true.';
const reasonFor = (address: string, allowPrivate: PrivateAccess): string | null => {
  const kind = classifyIp(address);
  if (kind === 'blocked') return BLOCKED;
  if (kind === 'private' && allowPrivate !== true && !(allowPrivate === 'loopback' && isLoopbackIp(address))) return PRIVATE;
  return null;
};

/** Gibt den Grund zurück, warum die Adresse nicht erreicht werden darf – oder null, wenn alles in Ordnung ist */
export async function forbiddenTarget(url: string, allowPrivate: PrivateAccess): Promise<string | null> {
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'Ungültige Adresse.';
    host = parsed.hostname.replace(/^\[|\]$/g, '');
  } catch {
    return 'Ungültige Adresse.';
  }
  let addresses: { address: string }[];
  try {
    addresses = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  } catch {
    return UNRESOLVABLE;
  }
  for (const { address } of addresses) {
    const reason = reasonFor(address, allowPrivate);
    if (reason) return reason;
  }
  return null;
}

/** Fehler, wenn die Adresse beim Verbinden doch auf ein gesperrtes Ziel zeigt */
export class ForbiddenTargetError extends Error {
  readonly code = 'EFORBIDDENTARGET';
  /** Nicht gesperrt, sondern nicht zu finden (kein Eintrag im DNS – oft ein Tippfehler) */
  readonly unresolvable = this.message === UNRESOLVABLE;
}

/**
 * POST an eine von außen einstellbare Adresse. Anders als `fetch` prüft das genau die IP-Adresse, zu der die
 * Verbindung aufgebaut wird: Eine vorab geprüfte Adresse könnte beim eigentlichen Senden schon auf etwas anderes
 * zeigen (der Name wird dann ein zweites Mal aufgelöst – „DNS-Rebinding“). Weiterleitungen werden nicht verfolgt.
 */
export function guardedPost(url: string, options: { headers?: Record<string, string>; body: string; timeoutMs: number; allowPrivate: boolean }): Promise<{ status: number }> {
  return guardedRequest('POST', url, options);
}

/**
 * Antwortet diese Adresse? Liefert den Status (erst mit HEAD; lehnt der Server das ab, mit GET – der Inhalt wird nie gelesen).
 * Für die Prüfung externer Links in der Qualitätssicherung; es gelten dieselben Sperren wie bei Webhooks.
 */
export async function guardedStatus(url: string, options: { timeoutMs: number; allowPrivate: boolean }): Promise<number> {
  const headers = { 'user-agent': 'Elysium-Linkpruefung', accept: '*/*' };
  const head = await guardedRequest('HEAD', url, { ...options, headers });
  if (![400, 403, 404, 405, 501].includes(head.status)) return head.status;
  return (await guardedRequest('GET', url, { ...options, headers })).status;
}

/** Antwort von `guardedGet`: Status, Content-Type, Ziel einer Weiterleitung und der (gekürzte) Inhalt als Text */
export interface GuardedPage {
  status: number;
  type: string;
  location: string | null;
  body: string;
}

/**
 * Eine Seite von einer im Backend eingegebenen Adresse lesen (z. B. um eine bestehende Website zu übernehmen).
 * Es gelten dieselben Sperren wie bei `guardedPost`; Weiterleitungen werden nicht verfolgt (`location` nennt das Ziel),
 * und gelesen wird höchstens `maxBytes`.
 */
export async function guardedGet(url: string, options: { headers?: Record<string, string>; timeoutMs: number; allowPrivate: boolean; maxBytes: number }): Promise<GuardedPage> {
  const res = await guardedRequest('GET', url, { ...options, read: options.maxBytes });
  return { status: res.status, type: res.type ?? '', location: res.location ?? null, body: res.body ?? '' };
}

/**
 * Anfrage mit Antwort – z. B. an die Schnittstelle eines KI-Anbieters, deren Adresse im Backend eingestellt wird.
 * Dieselben Sperren wie bei `guardedPost`, keine Weiterleitungen (`location` nennt das Ziel), gelesen wird höchstens `maxBytes`.
 */
export async function guardedFetch(
  method: 'GET' | 'POST',
  url: string,
  options: { headers?: Record<string, string>; body?: string; timeoutMs: number; allowPrivate: PrivateAccess; maxBytes: number },
): Promise<GuardedPage> {
  const res = await guardedRequest(method, url, { ...options, read: options.maxBytes });
  return { status: res.status, type: res.type ?? '', location: res.location ?? null, body: res.body ?? '' };
}

async function guardedRequest(
  method: 'POST' | 'HEAD' | 'GET',
  url: string,
  options: { headers?: Record<string, string>; body?: string; timeoutMs: number; allowPrivate: PrivateAccess; read?: number },
): Promise<{ status: number; type?: string; location?: string; body?: string }> {
  // Ein Objekt könnte bei der Prüfung eine andere Adresse nennen als beim Verbinden
  if (typeof url !== 'string') throw new ForbiddenTargetError('Die Adresse muss ein Text sein.');
  // Adressen, die direkt als IP dastehen, werden nicht aufgelöst – sie prüft diese Vorabprüfung
  const reason = await forbiddenTarget(url, options.allowPrivate);
  if (reason) throw new ForbiddenTargetError(reason);
  const target = new URL(url);
  const checkedLookup = (hostname: string, opts: unknown, callback: (err: Error | null, address?: unknown, family?: number) => void) => {
    const o = typeof opts === 'object' && opts ? (opts as { all?: boolean }) : {};
    dnsLookup(hostname, { ...o, all: true }, (err, found) => {
      if (err) return callback(err);
      const list = found as LookupAddress[];
      for (const { address } of list) {
        const blocked = reasonFor(address, options.allowPrivate);
        if (blocked) return callback(new ForbiddenTargetError(blocked));
      }
      if (!list.length) return callback(new Error('Keine Adresse gefunden'));
      if (o.all) callback(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    });
  };
  return new Promise((resolve, reject) => {
    const request = (target.protocol === 'https:' ? https : http).request(
      target,
      {
        method,
        headers: { ...options.headers, ...(options.body !== undefined ? { 'content-length': String(Buffer.byteLength(options.body)) } : {}) },
        // eigene Verbindung je Anfrage: Eine wiederverwendete Verbindung wäre an der Prüfung vorbei
        agent: false,
        lookup: checkedLookup as unknown as net.LookupFunction,
      },
      (response) => {
        if (!options.read) {
          clearTimeout(timer);
          resolve({ status: response.statusCode ?? 0 });
          // Der Inhalt der Antwort interessiert nicht
          response.destroy();
          return;
        }
        // Inhalt lesen – aber nie mehr als erlaubt; die Zeitgrenze gilt bis zum letzten Byte
        const type = String(response.headers['content-type'] ?? '');
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => {
          clearTimeout(timer);
          const raw = Buffer.concat(chunks).subarray(0, options.read);
          resolve({
            status: response.statusCode ?? 0,
            type,
            location: typeof response.headers.location === 'string' ? response.headers.location : undefined,
            body: raw.toString(/charset\s*=\s*["']?(iso-8859-1|latin1|windows-1252)/i.test(type) ? 'latin1' : 'utf8'),
          });
        };
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= options.read!) {
            finish();
            response.destroy();
          }
        });
        response.on('end', finish);
        response.on('error', finish);
      },
    );
    const timer = setTimeout(() => {
      const err = Object.assign(new Error('Zeitüberschreitung'), { name: 'TimeoutError' });
      reject(err); // nicht erst über „error“ – das kommt nicht mehr, wenn die Antwort schon da war
      request.destroy(err);
    }, options.timeoutMs);
    // „101 Switching Protocols“: Node übergibt die offene Verbindung und meldet weder Antwort noch Fehler
    request.on('upgrade', (_response, socket) => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error('Unerwartete Antwort (Protokollwechsel)'));
    });
    request.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    request.end(options.body);
  });
}
