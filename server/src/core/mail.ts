import net from 'node:net';
import nodemailer from 'nodemailer';
import type { AppConfig } from '../config';
import type { SettingsService } from './settings';
import { badRequest } from '../lib/errors';
import { classifyIp } from '../lib/net';

/** Verschlüsselung zum Mail-Server: STARTTLS (meist Port 587), TLS von Anfang an (meist 465) oder keine (nur lokal) */
export type MailSecurity = 'starttls' | 'tls' | 'none';

export interface SmtpConfig {
  host: string;
  port: number;
  security: MailSecurity;
  user: string | null;
  password: string | null;
  fromAddress: string;
  fromName: string | null;
}

/**
 * Gespeicherte Einstellungen (Schlüssel `mail`) – dazu die Adresse für Links in Mails und der Schalter „Mails senden“
 * (fehlt er, ist der Versand an)
 */
export interface MailSettings extends Omit<SmtpConfig, 'password'> {
  password: string | null;
  baseUrl: string | null;
  enabled?: boolean;
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Antworten gehen an diese Adresse statt an den Absender */
  replyTo?: string;
}

/** Baut den Versandweg – im Betrieb `nodemailer`, in Tests ein Fake */
export type MailTransportFactory = (cfg: SmtpConfig) => {
  sendMail(m: { from: string; to: string; subject: string; text: string; html: string; replyTo?: string }): Promise<unknown>;
};

/**
 * Versand fehlgeschlagen – die Meldung ist ein fester Satz für Menschen (übersetzbar), `detail` die Antwort des
 * Mail-Servers, falls sie mehr verrät (z. B. „550 Absender nicht erlaubt“)
 */
export class MailError extends Error {
  readonly detail?: string;
  /** Abgelehnt, bevor der Mail-Server angesprochen wurde (Probelauf, ausgeschaltet, nicht eingerichtet, unverschlüsselt) */
  readonly refused: boolean;
  constructor(message: string, options?: { cause?: unknown; detail?: string; refused?: boolean }) {
    super(message, options);
    this.name = 'MailError';
    if (options?.detail) this.detail = options.detail;
    this.refused = options?.refused ?? false;
  }
}

const BLOCKED_HOST = 'Diese Adresse ist als Mail-Server gesperrt (interne Dienste des Servers).';
const PLAIN_TEXT_REMOTE = 'Ohne Verschlüsselung nur an einen lokalen Mail-Server (z. B. Mailpit) – sonst STARTTLS oder TLS wählen.';
const MESSAGES = {
  notConfigured: 'Der Mail-Versand ist nicht eingerichtet.',
  off: 'Der Mail-Versand ist ausgeschaltet.',
  auth: 'Anmeldung am Mail-Server fehlgeschlagen – Zugangsdaten prüfen.',
  noPassword: 'Anmeldung am Mail-Server nicht möglich – Passwort oder Schlüssel fehlt.',
  unreachable: 'Mail-Server nicht erreichbar – Server und Port prüfen.',
  certificate: 'Zertifikat des Mail-Servers ist ungültig.',
  noStarttls: 'Der Mail-Server bietet keine Verschlüsselung per STARTTLS an – Verschlüsselung und Port prüfen (TLS meist Port 465, STARTTLS meist 587).',
  sender: 'Der Anbieter lehnt die Absender-Adresse ab – sie oder ihre Domain ist dort noch nicht bestätigt.',
  testOnly: 'Mit der Adresse zum Ausprobieren gehen Mails nur an dich selbst – für andere Empfänger muss die eigene Domain beim Anbieter bestätigt sein.',
  failed: 'Die Mail konnte nicht gesendet werden.',
  trial: 'Beim Probelauf eines Updates werden keine Mails gesendet.',
};

/** Benutzername ohne Passwort (bzw. ohne Schlüssel des Anbieters) – damit lässt sich an keinem Mail-Server anmelden */
export function lacksPassword(cfg: { user?: string | null; password?: string | null }): boolean {
  return !!cfg.user && !cfg.password;
}

/** Lokal: localhost, Loopback oder ein Name ohne Punkt (Docker-Dienst wie „mailpit“) – keine IPv6-Adresse außer ::1 */
function isLocalHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  return !!h && !h.includes('.') && !h.includes(':');
}

/** Unverschlüsselt zu einem fremden Server – das lehnt Elysium ab */
export function refusesPlainText(cfg: Pick<SmtpConfig, 'host' | 'security'>): boolean {
  return cfg.security === 'none' && !isLocalHost(cfg.host);
}

/**
 * Adresse, an der interne Dienste des Servers lauschen (z. B. die Metadaten eines Cloud-Anbieters) – dorthin baut auch
 * der Mail-Versand keine Verbindung auf. Der eigene Rechner und das interne Netz bleiben erlaubt: Dort stehen
 * Mail-Server häufig. Geprüft wird die eingetragene Adresse, kein Name, der erst aufgelöst werden müsste.
 */
export function blockedMailHost(host: string): boolean {
  const h = host.trim().replace(/^\[(.*)\]$/, '$1');
  return net.isIP(h) !== 0 && classifyIp(h) === 'blocked';
}

/**
 * Unverschlüsselt nur zu einem lokalen Mail-Server – sonst gingen Passwort und Links im Klartext durchs Netz. Und nie
 * an Adressen interner Dienste des Servers.
 */
export function validateSmtp(cfg: Pick<SmtpConfig, 'host' | 'security'>): void {
  if (blockedMailHost(cfg.host)) throw badRequest(BLOCKED_HOST);
  if (refusesPlainText(cfg)) throw badRequest(PLAIN_TEXT_REMOTE);
}

/**
 * Der ursprüngliche Fehler hinter einem MailError (Code und Text von nodemailer, z. B. „ECONNREFUSED“) – nur fürs Log
 * des Servers, nicht für die Oberfläche: Er hilft, wenn der Mail-Server selbst nichts geantwortet hat.
 */
export function mailCause(err: MailError): { code?: string; message?: string } | undefined {
  const c = err.cause;
  if (!c || typeof c !== 'object') return undefined;
  const { code, message } = c as { code?: unknown; message?: unknown };
  const out = { ...(typeof code === 'string' ? { code } : {}), ...(typeof message === 'string' && message ? { message: message.slice(0, 300) } : {}) };
  return out.code || out.message ? out : undefined;
}

/** Absender wie im Mail-Kopf üblich: `"Name" <adresse>` oder nur die Adresse */
function formatFrom(cfg: SmtpConfig): string {
  const name = cfg.fromName?.replace(/[\r\n]+/g, ' ').trim();
  return name ? `"${name.replace(/["\\]/g, '\\$&')}" <${cfg.fromAddress}>` : cfg.fromAddress;
}

/**
 * Antwort eines Versanddienstes, der den Absender nicht annimmt, weil dessen Domain (oder Adresse) dort nicht bestätigt
 * ist – z. B. „550 The example.com domain is not verified“. Bewusst eng: Ein unbekannter Empfänger gehört nicht dazu.
 */
const UNCONFIRMED_SENDER = /\b(domain|sender)\b[^.]{0,60}\b(is not|isn['’]t|not) (verified|validated|authori[sz]ed)\b|\bunverified (domain|sender)\b/i;

/** Absender ist die Adresse zum Ausprobieren eines Versanddienstes (bei Resend onboarding@resend.dev) – sie erreicht nur das eigene Konto dort */
const TEST_SENDER_ONLY = /\bonly send testing emails to your own\b/i;

/** Fehler von nodemailer in klare deutsche Meldungen übersetzen */
function describeError(err: unknown): MailError {
  const e = (err && typeof err === 'object' ? err : {}) as { code?: unknown; originalCode?: unknown; reason?: unknown; message?: unknown; response?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  const detail = [e.originalCode, e.reason, e.message].filter((v) => typeof v === 'string').join(' ');
  // Die Antwort des Servers geht immer mit (z. B. „550 Absender nicht erlaubt“) – sie erklärt oft, was genau fehlt
  const response = typeof e.response === 'string' ? e.response.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  const fail = (message: string) => new MailError(message, { cause: err, detail: response || undefined });
  if (code === 'EAUTH' || code === 'ENOAUTH') return fail(MESSAGES.auth);
  // Zertifikatsfehler kommen als Socket- oder TLS-Fehler; die Ursache steht im ursprünglichen Code bzw. Text
  if ((code === 'ESOCKET' || code === 'ETLS') && /cert|self[- ]signed|unable_to_verify/i.test(detail)) return fail(MESSAGES.certificate);
  // STARTTLS verlangt, der Server bietet es nicht an – meist die falsche Verschlüsselung zum Port
  if (code === 'ETLS') return fail(MESSAGES.noStarttls);
  if (['ECONNECTION', 'ETIMEDOUT', 'EDNS', 'ESOCKET'].includes(code)) return fail(MESSAGES.unreachable);
  // Die häufigste Hürde bei einem Versanddienst – ohne eigenen Satz stünde der Grund nur klein in der Antwort
  if (TEST_SENDER_ONLY.test(response)) return fail(MESSAGES.testOnly);
  if (UNCONFIRMED_SENDER.test(response)) return fail(MESSAGES.sender);
  return fail(MESSAGES.failed);
}

/**
 * Standard-Versandweg: SMTP über nodemailer, mit festen Zeitlimits (Verbindung 10 s, Begrüßung des Servers 10 s,
 * Senden 20 s). Die Begrüßung bleibt etwa aus, wenn auf Port 465 (TLS) STARTTLS gewählt ist – ohne eigenes Limit
 * wartete nodemailer 30 s.
 */
export const smtpTransport: MailTransportFactory = (cfg) =>
  nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.security === 'tls',
    requireTLS: cfg.security === 'starttls',
    // „Keine“ heißt keine: sonst schaltet nodemailer von sich aus auf STARTTLS um, wenn der Server es anbietet
    ignoreTLS: cfg.security === 'none',
    ...(cfg.user ? { auth: { user: cfg.user, pass: cfg.password ?? '' } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

/**
 * E-Mails per SMTP. Die Zugangsdaten kommen ganz oder gar nicht aus der Umgebung (ELYSIUM_SMTP_HOST gesetzt), sonst
 * aus den Einstellungen im Backend – kein Mischen Feld für Feld.
 */
export class MailService {
  constructor(
    private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly transport: MailTransportFactory = smtpTransport,
  ) {}

  private stored(): Partial<MailSettings> {
    return this.settings.get<Partial<MailSettings>>('mail', {});
  }

  /** Woher die SMTP-Werte kommen */
  source(): 'env' | 'settings' | 'none' {
    if (this.config.smtp) return 'env';
    return this.stored().host?.trim() ? 'settings' : 'none';
  }

  /** Die gültigen SMTP-Werte – null, solange Server oder Absender fehlen */
  smtp(): SmtpConfig | null {
    const s = this.config.smtp ?? this.stored();
    const host = s.host?.trim() ?? '';
    const fromAddress = s.fromAddress?.trim() ?? '';
    if (!host || !fromAddress) return null;
    const security: MailSecurity = s.security === 'tls' || s.security === 'none' ? s.security : 'starttls';
    const port = Number(s.port);
    return {
      host,
      port: Number.isInteger(port) && port > 0 && port < 65536 ? port : security === 'tls' ? 465 : security === 'none' ? 25 : 587,
      security,
      user: s.user || null,
      password: s.password || null,
      fromAddress,
      fromName: s.fromName?.trim() || null,
    };
  }

  /** Basis für Links in Mails: die öffentliche Adresse aus der Konfiguration, sonst die gespeicherte – nie der Host-Header */
  baseUrl(): string | null {
    const url = this.config.publicUrl || this.stored().baseUrl;
    return url ? url.replace(/(?<!\/)\/+$/, '') : null;
  }

  /**
   * Eingerichtet heißt: Server und Absender stehen fest, Links in Mails haben eine Adresse, und der Versand ginge auch
   * hinaus (unverschlüsselt nur an einen lokalen Server – das gilt auch für Werte aus der Umgebung; zu einem
   * Benutzernamen gehört ein Passwort)
   */
  configured(): boolean {
    const smtp = this.smtp();
    return !!smtp && !refusesPlainText(smtp) && !blockedMailHost(smtp.host) && !lacksPassword(smtp) && !!this.baseUrl();
  }

  /** Schalter „Mails senden“ – gilt auch, wenn die SMTP-Werte aus der Umgebung kommen; fehlt er, ist der Versand an */
  enabled(): boolean {
    return this.stored().enabled !== false;
  }

  /** Verfügbar heißt: eingerichtet und eingeschaltet – nur dann bietet Elysium etwas an, das eine Mail verschickt */
  available(): boolean {
    return this.configured() && this.enabled();
  }

  /** Mit `evenIfOff` geht die Mail auch bei ausgeschaltetem Versand – nur für die Test-Mail an die eigene Adresse */
  async send(m: OutgoingMail, opts: { evenIfOff?: boolean } = {}): Promise<void> {
    // Der Probelauf eines Updates arbeitet an einer Kopie der Datenbank – Mails von dort gingen an echte Personen
    if (this.config.trial) throw new MailError(MESSAGES.trial, { refused: true });
    if (!opts.evenIfOff && !this.enabled()) throw new MailError(MESSAGES.off, { refused: true });
    const cfg = this.smtp();
    if (!cfg) throw new MailError(MESSAGES.notConfigured, { refused: true });
    // Auch Werte aus der Umgebung gehen nie unverschlüsselt an einen fremden Server
    try {
      validateSmtp(cfg);
    } catch (err) {
      throw new MailError(err instanceof Error && err.message === BLOCKED_HOST ? BLOCKED_HOST : PLAIN_TEXT_REMOTE, { cause: err, refused: true });
    }
    // Die Anmeldung könnte nur scheitern – und der Mail-Server antwortete darauf mit nichts, das weiterhilft
    if (lacksPassword(cfg)) throw new MailError(MESSAGES.noPassword, { refused: true });
    try {
      // Der Betreff enthält z. B. den Namen der Website – ein Zeilenumbruch darin ergäbe eine neue Kopfzeile
      const subject = m.subject.replace(/[\r\n]+/g, ' ').trim();
      // Ebenso die Antwortadresse (kommt z. B. aus einem Formular)
      const replyTo = m.replyTo?.replace(/[\r\n]+/g, ' ').trim();
      await this.transport(cfg).sendMail({ from: formatFrom(cfg), to: m.to, subject, text: m.text, html: m.html, ...(replyTo ? { replyTo } : {}) });
    } catch (err) {
      throw describeError(err);
    }
  }
}
