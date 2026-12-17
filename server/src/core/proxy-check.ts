import net from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyBaseLogger } from 'fastify';
import { classifyIp } from '../lib/net';

/** Hinweis für das Backend: Wann und von welcher Adresse zuerst Proxy-Header kamen, denen nicht geglaubt wird */
export interface ProxyHint {
  peer: string;
  since: string;
}

/**
 * Erkennt einen Reverse Proxy, dem nicht vertraut wird: Kommen `X-Forwarded-For` oder `Forwarded` von einem Absender
 * auf diesem Rechner oder im privaten Netz, obwohl ELYSIUM_TRUST_PROXY fehlt, sitzt fast sicher ein Proxy davor. Dann
 * sieht der Server alle Besucher unter der Adresse des Proxys – und jede Grenze pro Besucher gilt für alle zusammen
 * (Anmelde-Bremse: fünf falsche Passwörter irgendeines Besuchers sperren die Anmeldung für alle).
 *
 * Gemeldet wird einmal im Protokoll; danach steht der Hinweis für die Übersicht im Backend bereit, bis zum Neustart.
 * Header von öffentlichen Adressen zählen nicht: Das kann jeder Client senden, ein eigener Proxy ist es nicht.
 */
export class ProxyCheck {
  private found: ProxyHint | null = null;

  constructor(
    private readonly trustProxy: boolean | string,
    private readonly log: FastifyBaseLogger,
  ) {}

  get hint(): ProxyHint | null {
    return this.found;
  }

  inspect(peer: string | undefined, headers: IncomingHttpHeaders): void {
    if (this.found || this.trustProxy !== false || !peer) return;
    if (headers['x-forwarded-for'] === undefined && headers.forwarded === undefined) return;
    if (!net.isIP(peer) || classifyIp(peer) === 'public') return;
    this.found = { peer, since: new Date().toISOString() };
    this.log.warn(
      { peer },
      'Anfragen kommen über einen Proxy, dem nicht vertraut wird (X-Forwarded-For/Forwarded von einer lokalen oder privaten Adresse). Alle Besucher zählen so als einer – die Anmelde-Bremse und die Grenzen pro Besucher gelten für alle zusammen. ELYSIUM_TRUST_PROXY setzen (z. B. loopback), siehe Dokumentation „Running in production“.',
    );
  }
}
