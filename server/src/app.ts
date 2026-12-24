import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { AppConfig } from './config';
import { openConfigured } from './db/connection';
import { DatabaseUnavailable } from './db/mysql/bridge';
import { createContext, type AppContext } from './core/context';
import { HttpError, frameworkMessage, unauthorized } from './lib/errors';
import { resolveSession } from './auth/session';
import { AGENT_CALL_HEADER, agentCall } from './auth/agent';
import { sessionToken } from './routes/helpers';
import { installRoutes } from './routes/install';
import { authRoutes } from './routes/auth';
import { securityRoutes } from './routes/security';
import { linkRoutes } from './routes/links';
import { mcpRoutes } from './routes/mcp';
import { collabRoutes } from './routes/collab';
import { qualityRoutes } from './routes/quality';
import { libraryRoutes } from './routes/library';
import { releaseRoutes } from './routes/releases';
import { visitRoutes } from './routes/visits';
import { liveRoutes } from './routes/live';
import { userRoutes } from './routes/users';
import { pageRoutes } from './routes/pages';
import { publishingRoutes } from './routes/publishing';
import { elementRoutes } from './routes/elements';
import { contentTypeRoutes } from './routes/content-types';
import { recordRoutes } from './routes/records';
import { moduleRoutes } from './routes/modules';
import { trashRoutes } from './routes/trash';
import { systemRoutes } from './routes/system';
import { dashboardRoutes } from './routes/dashboard';
import { tokenRoutes } from './routes/tokens';
import { extensionRoutes } from './routes/extensions';
import { extensionDraftRoutes } from './routes/extension-drafts';
import { transferRoutes } from './routes/transfer';
import { redirectRoutes } from './routes/redirects';
import { backupRoutes } from './routes/backups';
import { webhookRoutes } from './routes/webhooks';
import { mediaRoutes } from './routes/media';
import { mailRoutes } from './routes/mail';
import { updateRoutes } from './routes/updates';
import { deliveryRoutes } from './routes/delivery';
import { uploadRoutes } from './routes/uploads';
import { previewRoutes } from './routes/preview';
import type { ExtensionDefinition } from './extensions/sdk';
import { MESSAGES as UPDATE_MESSAGES, type UpdateRunnerOptions } from './core/update-runner';
import type { MailTransportFactory } from './core/mail';
import { clientNetwork } from './lib/net';

export interface BuildOptions {
  logger?: boolean;
  /** Zusätzliche Extensions (z. B. für Tests) – werden neben dem Extension-Ordner geladen. */
  extensions?: ExtensionDefinition[];
  /** Ersetzt die Abfrage der Releases bei GitHub (für Tests). */
  fetchReleases?: () => Promise<unknown[]>;
  /** Installierte Version (für Tests; Standard: aus der package.json) */
  installedVersion?: string;
  /** Teile des Update-Ablaufs austauschen – Download, npm, Probelauf, Beenden (für Tests) */
  updateRunner?: Partial<UpdateRunnerOptions>;
  /** Versandweg für Mails austauschen (für Tests) */
  mailTransport?: MailTransportFactory;
  /** Log hierhin schreiben statt auf die Konsole (für Tests) */
  logStream?: NodeJS.WritableStream;
}

/** Diese Anfragen ändern nichts – sie gehen auch während eines Updates durch */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/**
 * Anfragen per POST, die auch während der Update-Sperre gehen: Anmelden (auch per Passkey), Abmelden und das Öffnen eines
 * Links aus einer Mail (`/api/auth/link/info` liest nur – bis 0.8 war das ein GET). Das Passwort über den Link setzen
 * (`/api/auth/link`) bleibt gesperrt wie bisher: Es ginge bei einem Rückfall still verloren.
 */
const LOCK_EXEMPT = new Set(['/api/auth/login', '/api/auth/logout', '/api/auth/passkey-login', '/api/auth/passkey-login/options', '/api/auth/link/info']);

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Pfad so, wie ihn der Router sieht (einmal dekodiert) – sonst ließen sich die Präfix-Prüfungen mit „/api/%61dmin“ umgehen */
const pathOf = (url: string) => {
  // Der Router schneidet auch bei „#“ ab – hier genauso, sonst sähen Prüfung und Router verschiedene Pfade
  // … und Schema + Host, falls die Anfrage die vollständige Adresse nennt („POST http://host/api/auth/login“)
  const path = (url.split(/[?#]/)[0] ?? '/').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '') || '/';
  // Alles, was danach nicht wie ein Pfad aussieht, gilt im Zweifel als Admin-Bereich
  if (!path.startsWith('/')) return '/api/admin/';
  try {
    return decodeURIComponent(path);
  } catch {
    // Kaputte Kodierung: im Zweifel wie das Admin-API behandeln (Anmeldung, CSRF-Schutz, kein CORS, kein Cache)
    return '/api/admin/';
  }
};
const isAdminApi = (path: string) => path.startsWith('/api/admin') || path.startsWith('/api/auth') || path.startsWith('/api/install');
/** Tokens in der Adresse (Einmal-Links aus Mails, Installation) kommen nie im Klartext ins Protokoll */
export const hideTokens = (url: string) => url.replace(/([?&]token=)[^&#]*/gi, '$1***');
/** Wie Fastifys eigene Darstellung einer Anfrage im Log – nur ohne Tokens in der Adresse */
const logRequest = (req: { method?: string; url?: string; host?: string; ip?: string; socket?: { remotePort?: number } }) => ({
  method: req.method,
  url: hideTokens(req.url ?? ''),
  host: req.host,
  remoteAddress: req.ip,
  remotePort: req.socket?.remotePort,
});

/** Browser-Funktionen, die weder das Backend noch die Auslieferung braucht – auch kein eingebettetes Fremd-Frame */
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';
/**
 * Sicherheits-Kopfzeilen für Antworten, die Fastify gibt, bevor Hooks laufen (z. B. 400 für eine Adresse wie „/%“).
 * Entspricht den Vorgaben von helmet unten, nur strenger beim Inhalt: Die Antwort ist eine kurze JSON-Meldung.
 */
const BARE_SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Origin-Agent-Cluster': '?1',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'X-XSS-Protection': '0',
  'Permissions-Policy': PERMISSIONS_POLICY,
  'Cache-Control': 'no-store',
};

const isAdminArea = (url: string) => {
  const path = pathOf(url);
  return isAdminApi(path) || path.startsWith('/admin');
};

export async function buildApp(config: AppConfig, options: BuildOptions = {}): Promise<{ app: FastifyInstance; ctx: AppContext }> {
  const serverOptions: FastifyServerOptions = {
    logger: options.logger === false ? false : { level: config.logLevel, serializers: { req: logRequest }, ...(options.logStream ? { stream: options.logStream } : {}) },
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
    // Fastify schaltet das Zeitlimit von Node sonst ab: Eine Anfrage, deren Inhalt nie zu Ende kommt, bliebe für immer
    // offen und hielte das bisher Gesendete im Speicher. Fünf Minuten reichen auch für große Uploads und Importe.
    requestTimeout: 5 * 60_000,
    // Fehler, bevor eine Route gefunden ist (kaputte Prozent-Kodierung, zu lange Parameter): ohne Hooks, also auch ohne
    // helmet – die Kopfzeilen kommen deshalb hier dazu. Den angefragten Pfad wiederholt die Meldung nicht.
    frameworkErrors: (error, _req, res) => {
      const internal = error.code === 'FST_ERR_ASYNC_CONSTRAINT';
      const reply = res as unknown as FastifyReply;
      void reply
        .headers(BARE_SECURITY_HEADERS)
        .code(internal ? 500 : 400)
        .send(internal ? { error: 'INTERNAL', message: 'Interner Serverfehler.' } : { error: 'BAD_REQUEST', message: 'Die Adresse ist ungültig.' });
    },
  };
  const app: FastifyInstance = Fastify(serverOptions);

  const db = openConfigured(config, 'server');
  /** Für das Update: sauber herunterfahren und mit dem Neustart-Code enden (hängt etwas, nach 5 s trotzdem) */
  const exitForUpdate = (code: number) => {
    setTimeout(() => process.exit(code), 5_000).unref();
    void app
      .close()
      .catch((err) => app.log.error({ err }, 'Beenden vor dem Update nicht sauber'))
      .finally(() => process.exit(code));
  };
  const ctx = createContext(db, config, app.log, {
    fetchReleases: options.fetchReleases,
    installed: options.installedVersion,
    updateRunner: { exit: exitForUpdate, ...options.updateRunner },
    mailTransport: options.mailTransport,
  });
  app.addHook('onClose', async () => {
    ctx.updateRunner.close();
    await ctx.updateRunner.idle();
    ctx.webhooks.close();
    ctx.backups.stop();
    ctx.updates.close();
    ctx.extensions.stopScheduler();
    db.close();
  });

  await ctx.extensions.loadFrom(config.extensionsDir);
  for (const def of options.extensions ?? []) await ctx.extensions.register(def);
  // Im Probelauf eines Updates (ELYSIUM_TRIAL=1, an einer Kopie der Datenbank) läuft nichts von selbst
  if (!config.trial) {
    ctx.extensions.startScheduler(); // regelmäßige Aufgaben (laufen nur für eingeschaltete Extensions)
    ctx.backups.start(); // tägliche Sicherung (abschaltbar unter Einstellungen)
    ctx.updates.start(); // täglich nach neuen Versionen sehen (abschaltbar mit ELYSIUM_UPDATE_CHECK=false)
    ctx.updates.report(); // Ergebnis eines Updates von eben ins Protokoll
    void ctx.updateRunner.cleanup(); // Reste abgebrochener Updates wegräumen
    // Einmalig nach dem Start, im Hintergrund: Maße gedrehter Fotos richtigstellen (bis 0.6.0 ohne Rücksicht auf die
    // Ausrichtung gespeichert). Hält den Start nie auf – der Wächter wartet nach einem Update nur begrenzt.
    app.addHook('onListen', async () => {
      if (!ctx.settings.isInstalled() || ctx.settings.get('media_rotation_fixed', false)) return;
      void ctx.media
        .fixRotatedSizes()
        .then((fixed) => {
          if (fixed) app.log.info({ fixed }, 'Maße gedrehter Fotos korrigiert');
          if (ctx.db.open) ctx.settings.set('media_rotation_fixed', true);
        })
        .catch((err: unknown) => app.log.warn({ err }, 'Maße gedrehter Fotos ließen sich nicht korrigieren'));
    });
  }

  // ---------------------------------------------------------------- Sicherheit

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        // Live-Vorschau: das Frontend läuft im Editor als iframe
        frameSrc: ["'self'", 'http:', 'https:'],
        mediaSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginEmbedderPolicy: false,
  });

  // helmet kennt Permissions-Policy nicht – für alle Antworten (Routen mit eigenem Schreiben übernehmen die Kopfzeilen).
  // Nicht für die Oberfläche unter /admin: Dort läuft im visuellen Editor das eigene Frontend als iframe, und die Regeln
  // der einbettenden Seite gälten auch für es – Kamera, Standort oder Bezahlen gingen in der Vorschau nicht mehr.
  app.addHook('onRequest', async (req, reply) => {
    const path = pathOf(req.url);
    if (path === '/admin' || path.startsWith('/admin/')) return;
    reply.header('Permissions-Policy', PERMISSIONS_POLICY);
  });

  // CORS nur für die öffentliche Delivery-API & Uploads – nie für das Admin-API.
  await app.register(cors, {
    delegator: (req, cb) => {
      const url = req.url ?? '/';
      if (isAdminArea(url)) return cb(null, { origin: false });
      const origins = ctx.settings.site().corsOrigins;
      cb(null, {
        origin: origins.length ? origins : '*',
        // Schreiben dürfen fremde Ursprünge nur an öffentliche Routen von Extensions (z. B. ein Formular absenden).
        // Ohne Cookies (credentials: false) und ohne den Header des Backends – der CSRF-Schutz bleibt, wie er ist.
        // … und die Meldung eines Seitenaufrufs für die Besucherstatistik.
        methods: pathOf(url).startsWith('/api/ext/') || pathOf(url) === '/api/delivery/visit' ? ['GET', 'HEAD', 'OPTIONS', 'POST'] : ['GET', 'HEAD', 'OPTIONS'],
        allowedHeaders: ['Authorization', 'Content-Type'],
        credentials: false,
        maxAge: 86_400,
      });
    },
  });

  // Zugriffsbegrenzung je Absender wie bei der Anmelde-Bremse: IPv4-Adresse bzw. IPv6-/64-Netz (ein Anschluss hat davon
  // beliebig viele Adressen – sonst ließe sich jede Grenze durch Wechseln der Adresse umgehen)
  await app.register(rateLimit, { global: false, keyGenerator: (req) => clientNetwork(req.ip) });
  await app.register(cookie);
  await app.register(multipart);

  app.decorateRequest('auth', null);

  // Während des Updates (Sicherung bis Neustart, wenige Sekunden) wird nichts gespeichert – sonst fehlte es in der
  // Sicherung bzw. ginge beim automatischen Rückfall verloren. Lesen, Anmelden und Abmelden gehen weiter – aber nur
  // genau die: Passwort, zweiter Faktor, Passkeys oder das eigene Konto ändern gehört zu „Speichern“ (eine solche
  // Änderung wäre nach einem Rückfall still wieder weg).
  app.addHook('onRequest', async (req, reply) => {
    if (!ctx.updateRunner.locked || READ_METHODS.has(req.method) || LOCK_EXEMPT.has(pathOf(req.url))) return;
    return reply.code(503).header('retry-after', '30').send({ error: 'UPDATING', message: UPDATE_MESSAGES.locked });
  });

  // Proxy davor, dem nicht vertraut wird? Einmal warnen (siehe ProxyCheck)
  app.addHook('onRequest', async (req) => {
    ctx.proxyCheck.inspect(req.socket?.remoteAddress ?? req.ip, req.headers);
  });

  app.addHook('onRequest', async (req) => {
    req.auth = null;
    const url = req.url;
    const installed = ctx.settings.isInstalled();

    const token = installed ? sessionToken(req) : undefined;
    if (!installed) {
      const path = pathOf(url);
      const allowed = path.startsWith('/api/install') || path.startsWith('/api/meta') || path.startsWith('/admin');
      if (!allowed) throw new HttpError(503, 'NOT_INSTALLED', 'Elysium CMS ist noch nicht installiert. Öffne /admin/install.');
    } else {
      // Interner Aufruf eines Agenten (MCP): Wer handelt, hat die MCP-Route bereits geprüft und für diesen einen Aufruf hinterlegt
      const agent = agentCall(req.headers[AGENT_CALL_HEADER]);
      if (agent) req.auth = agent;
      else if (token) req.auth = resolveSession(db, token);
    }

    // Das Admin-API ist nur für Angemeldete: schon hier abweisen, bevor Fastify den Body einliest und parst
    // (sonst könnte jeder ohne Anmeldung große Bodys in den Speicher laden lassen).
    if (installed && !req.auth && pathOf(url).startsWith('/api/admin')) throw unauthorized();

    // CSRF: Zustandsändernde Requests mit Cookie-Auth müssen den eigenen Header mitsenden.
    // Fremde Seiten können diesen Header nicht ohne CORS-Freigabe setzen.
    // Ausnahme: die Meldung eines Seitenaufrufs. Sie kommt vom Browser der Website – ist dort jemand im Backend
    // angemeldet, hängt das Cookie zwar an, aber die Meldung tut nichts in seinem Namen.
    if (UNSAFE_METHODS.has(req.method) && (token || isAdminArea(url)) && pathOf(url) !== '/api/delivery/visit') {
      if (req.headers['x-requested-with'] !== 'elysium') {
        throw new HttpError(403, 'CSRF', 'Anfrage abgelehnt (CSRF-Schutz).');
      }
    }
  });

  // Antworten des Admin-APIs enthalten persönliche bzw. interne Daten – sie dürfen weder im Browser-Cache
  // noch in einem Proxy landen (z. B. nach dem Abmelden über „Zurück“ wieder sichtbar werden).
  app.addHook('onSend', async (req, reply) => {
    // (Extension-Routen ebenso: Was sie liefern, kann angemeldeten Personen gehören – wer dort Zwischenspeichern will, setzt den Header selbst)
    const path = pathOf(req.url);
    if ((isAdminApi(path) || path.startsWith('/api/ext/') || path.startsWith('/api/mcp')) && !reply.hasHeader('Cache-Control')) {
      reply.header('Cache-Control', 'no-store');
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      const fields: Record<string, string> = {};
      for (const issue of err.issues) {
        const key = issue.path.map(String).join('.') || '_';
        fields[key] ??= issue.message;
      }
      return reply.code(422).send({ error: 'INVALID_FIELDS', message: 'Einige Felder sind ungültig.', details: { fields } });
    }
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
    }
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.statusCode && e.statusCode < 500) {
      const message = e.statusCode === 429 ? 'Zu viele Anfragen. Bitte warte einen Moment.' : frameworkMessage(e);
      return reply.code(e.statusCode).send({ error: e.code ?? 'ERROR', message });
    }
    if (err instanceof DatabaseUnavailable) {
      req.log.error({ reason: err.message }, 'Datenbank nicht erreichbar');
      return reply.code(503).header('retry-after', '5').send({ error: 'DATABASE_UNAVAILABLE', message: 'Die Datenbank ist gerade nicht erreichbar. Bitte in einem Moment noch einmal versuchen.' });
    }
    if (e.code === 'SQLITE_TOOBIG') {
      req.log.warn(err);
      return reply.code(400).send({ error: 'TOO_LONG', message: 'Ein Wert ist zu lang für die Datenbank – zum Beispiel die Adresse einer sehr tief verschachtelten Seite. Es wurde nichts geändert.' });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'INTERNAL', message: 'Interner Serverfehler.' });
  });

  // ---------------------------------------------------------------- Routen

  await installRoutes(app, ctx);
  await authRoutes(app, ctx);
  await securityRoutes(app, ctx);
  await linkRoutes(app, ctx);
  await userRoutes(app, ctx);
  await pageRoutes(app, ctx);
  await publishingRoutes(app, ctx);
  await elementRoutes(app, ctx);
  await contentTypeRoutes(app, ctx);
  await recordRoutes(app, ctx);
  await moduleRoutes(app, ctx);
  await trashRoutes(app, ctx);
  await systemRoutes(app, ctx);
  await dashboardRoutes(app, ctx);
  await tokenRoutes(app, ctx);
  await extensionRoutes(app, ctx);
  await extensionDraftRoutes(app, ctx);
  await transferRoutes(app, ctx);
  await redirectRoutes(app, ctx);
  await backupRoutes(app, ctx);
  await webhookRoutes(app, ctx);
  await mediaRoutes(app, ctx);
  await mailRoutes(app, ctx);
  await updateRoutes(app, ctx);
  await collabRoutes(app, ctx);
  await qualityRoutes(app, ctx);
  await libraryRoutes(app, ctx);
  await releaseRoutes(app, ctx);
  await visitRoutes(app, ctx);
  await mcpRoutes(app, ctx);
  await ctx.extensions.mountRoutes(app);

  // Nur reply.sendFile bereitstellen – ausgeliefert wird über eigene Routen (Uploads mit Bild-Varianten, Demo)
  await app.register(fastifyStatic, { root: config.uploadsDir, serve: false });
  await uploadRoutes(app, ctx);
  await previewRoutes(app);

  const adminIndex = path.join(config.adminDistDir, 'index.html');
  const hasAdminBuild = fs.existsSync(adminIndex);
  if (hasAdminBuild) {
    await app.register(fastifyStatic, { root: config.adminDistDir, prefix: '/admin/', index: ['index.html'], decorateReply: false });
  }
  app.get('/admin', async (_req, reply) => reply.redirect('/admin/'));

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/admin')) {
      // Fehlende Dateien der Oberfläche (etwa die einer älteren Version in einem noch offenen Tab) sind wirklich weg –
      // die Startseite statt dessen ließe das Nachladen mit einem unklaren Fehler scheitern
      if (req.url.startsWith('/admin/assets/')) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Nicht gefunden.' });
      if (hasAdminBuild && req.method === 'GET') return reply.type('text/html').sendFile('index.html', config.adminDistDir);
      return reply
        .code(404)
        .send({ error: 'NOT_FOUND', message: 'Admin-Build fehlt. Starte „npm run dev“ (Admin auf :5173) oder baue mit „npm run build“.' });
    }
    return reply.code(404).send({ error: 'NOT_FOUND', message: 'Nicht gefunden.' });
  });

  // Zuletzt: Pfad-basierte Delivery (fängt alle übrigen GET-Requests).
  await deliveryRoutes(app, ctx);
  await liveRoutes(app, ctx);

  return { app, ctx };
}
