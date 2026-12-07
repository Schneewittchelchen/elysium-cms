import nodemailer from 'nodemailer';
import type { AppConfig } from '../config';
import type { SettingsService } from './settings';
import { badRequest } from '../lib/errors';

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

/** Gespeicherte Einstellungen (Schlüssel `mail`) – dazu die Adresse für Links in Mails */
export interface MailSettings extends Omit<SmtpConfig, 'password'> {
  password: string | null;
  baseUrl: string | null;
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Baut den Versandweg – im Betrieb `nodemailer`, in Tests ein Fake */
export type MailTransportFactory = (cfg: SmtpConfig) => {
  sendMail(m: { from: string; to: string; subject: string; text: string; html: string }): Promise<unknown>;
};

/**
 * Versand fehlgeschlagen – die Meldung ist ein fester Satz für Menschen (übersetzbar), `detail` die Antwort des
 * Mail-Servers, falls sie mehr verrät (z. B. „550 Absender nicht erlaubt“)
 */
export class MailError extends Error {
  readonly detail?: string;
  constructor(message: string, options?: { cause?: unknown; detail?: string }) {
    super(message, options);
    this.name = 'MailError';
    if (options?.detail) this.detail = options.detail;
  }
}

const PLAIN_TEXT_REMOTE = 'Ohne Verschlüsselung nur an einen lokalen Mail-Server (z. B. Mailpit) – sonst STARTTLS oder TLS wählen.';
const MESSAGES = {
  notConfigured: 'Der Mail-Versand ist nicht eingerichtet.',
  auth: 'Anmeldung am Mail-Server fehlgeschlagen – Benutzername oder Passwort prüfen.',
  unreachable: 'Mail-Server nicht erreichbar – Server und Port prüfen.',
  certificate: 'Zertifikat des Mail-Servers ist ungültig.',
  failed: 'Die Mail konnte nicht gesendet werden.',
  trial: 'Beim Probelauf eines Updates werden keine Mails gesendet.',
};

/** Lokal: localhost, Loopback oder ein Name ohne Punkt (Docker-Dienst wie „mailpit“) – keine IPv6-Adresse außer ::1 */
function isLocalHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  return !!h && !h.includes('.') && !h.includes(':');
}

/** Unverschlüsselt nur zu einem lokalen Mail-Server – sonst gingen Passwort und Links im Klartext durchs Netz */
export function validateSmtp(cfg: Pick<SmtpConfig, 'host' | 'security'>): void {
  if (cfg.security === 'none' && !isLocalHost(cfg.host)) throw badRequest(PLAIN_TEXT_REMOTE);
}

/** Absender wie im Mail-Kopf üblich: `"Name" <adresse>` oder nur die Adresse */
function formatFrom(cfg: SmtpConfig): string {
  const name = cfg.fromName?.replace(/[\r\n]+/g, ' ').trim();
  return name ? `"${name.replace(/["\\]/g, '\\$&')}" <${cfg.fromAddress}>` : cfg.fromAddress;
}

/** Fehler von nodemailer in klare deutsche Meldungen übersetzen */
function describeError(err: unknown): MailError {
  const e = (err && typeof err === 'object' ? err : {}) as { code?: unknown; originalCode?: unknown; reason?: unknown; message?: unknown; response?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  const detail = [e.originalCode, e.reason, e.message].filter((v) => typeof v === 'string').join(' ');
  const fail = (message: string, reply?: string) => new MailError(message, { cause: err, detail: reply });
  if (code === 'EAUTH' || code === 'ENOAUTH') return fail(MESSAGES.auth);
  // Zertifikatsfehler kommen als Socket- oder TLS-Fehler; die Ursache steht im ursprünglichen Code bzw. Text
  if ((code === 'ESOCKET' || code === 'ETLS') && /cert|self[- ]signed|unable_to_verify/i.test(detail)) return fail(MESSAGES.certificate);
  if (['ECONNECTION', 'ETIMEDOUT', 'EDNS', 'ESOCKET'].includes(code)) return fail(MESSAGES.unreachable);
  // Sonst die Antwort des Servers mitgeben (z. B. „550 Absender nicht erlaubt“) – sie erklärt meist, was fehlt
  const response = typeof e.response === 'string' ? e.response.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return fail(MESSAGES.failed, response || undefined);
}

/** Standard-Versandweg: SMTP über nodemailer, mit festen Zeitlimits (Verbindung 10 s, Senden 20 s) */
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
    return url ? url.replace(/\/+$/, '') : null;
  }

  /** Eingerichtet heißt: Server und Absender stehen fest, und Links in Mails haben eine Adresse */
  configured(): boolean {
    return !!this.smtp() && !!this.baseUrl();
  }

  async send(m: OutgoingMail): Promise<void> {
    // Der Probelauf eines Updates arbeitet an einer Kopie der Datenbank – Mails von dort gingen an echte Personen
    if (this.config.trial) throw new MailError(MESSAGES.trial);
    const cfg = this.smtp();
    if (!cfg) throw new MailError(MESSAGES.notConfigured);
    // Auch Werte aus der Umgebung gehen nie unverschlüsselt an einen fremden Server
    try {
      validateSmtp(cfg);
    } catch (err) {
      throw new MailError(PLAIN_TEXT_REMOTE, { cause: err });
    }
    try {
      // Der Betreff enthält z. B. den Namen der Website – ein Zeilenumbruch darin ergäbe eine neue Kopfzeile
      const subject = m.subject.replace(/[\r\n]+/g, ' ').trim();
      await this.transport(cfg).sendMail({ from: formatFrom(cfg), to: m.to, subject, text: m.text, html: m.html });
    } catch (err) {
      throw describeError(err);
    }
  }
}
