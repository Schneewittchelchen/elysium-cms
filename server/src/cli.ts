/**
 * Elysium-CMS-CLI – Verwaltung ohne Browser.
 *
 *   npm run cli -- install              Interaktive Installation im Terminal
 *   npm run cli -- install --json       Installation aus JSON auf stdin (für Skripte/Installer)
 *   npm run cli -- create-user          Weiteren Benutzer anlegen
 *   npm run cli -- reset-password       Passwort zurücksetzen & Sperre aufheben (--activate: deaktiviertes Konto wieder aktivieren)
 *   npm run cli -- reset-2fa            Authenticator-App und Passkeys eines Kontos entfernen (Gerät verloren)
 *   npm run cli -- status               Zustand der Installation
 *   npm run cli -- update               Neue Version vorbereiten (Server vorher beenden); eingesetzt wird sie mit npm start
 */
import { loadConfig } from './config'; // zuerst: lädt .env
import fs from 'node:fs';
import { exportContent } from './content/transfer';
import { exportTarget, importFromCli, importOptions, inDocker, setPasswordFromCli, stripLocationsFromCli, writableDir } from './core/cli-actions';
import Fastify from 'fastify';
import * as p from '@clack/prompts';
import { openConfigured } from './db/connection';
import { createContext, type AppContext } from './core/context';
import { installInputSchema, performInstall, type InstallInput } from './core/install';
import { emailSchema, passwordSchema } from './routes/helpers';
import { hashPassword } from './lib/crypto';
import { destroyUserSessions, revokeUserTokens } from './auth/session';
import { now } from './db/connection';
import { listBackups } from './core/backups';
import { restoreCommand } from './core/restore-cli';
import { databaseCommand } from './core/database-cli';
import { updateCommand } from './core/update-cli';

const [command = 'help', ...args] = process.argv.slice(2);
const config = loadConfig();

function context(): AppContext {
  const db = openConfigured(config);
  return createContext(db, config, Fastify({ logger: { level: 'warn' } }).log);
}

/** Zod-Prüfung als clack-Validator: gibt die erste Fehlermeldung zurück. */
const check = (schema: { safeParse(v: unknown): { success: boolean; error?: { issues: { message: string }[] } } }) => (value: string | undefined) => {
  const res = schema.safeParse(value ?? '');
  return res.success ? undefined : res.error?.issues[0]?.message;
};

function bail<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value) || typeof value === 'symbol') {
    p.cancel('Abgebrochen.');
    process.exit(1);
  }
  return value as Exclude<T, symbol>;
}

async function askPassword(message: string): Promise<string> {
  for (;;) {
    const pw = bail(await p.password({ message, mask: '•', validate: check(passwordSchema) }));
    const repeat = bail(await p.password({ message: 'Passwort wiederholen', mask: '•' }));
    if (pw === repeat) return pw;
    p.log.error('Die Passwörter stimmen nicht überein.');
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

// ---------------------------------------------------------------- Befehle

async function install() {
  const ctx = context();
  if (ctx.settings.isInstalled()) {
    console.error('Elysium CMS ist bereits installiert.');
    process.exit(1);
  }

  if (args.includes('--json')) {
    const parsed = installInputSchema.safeParse(JSON.parse(await readStdin()));
    if (!parsed.success) {
      console.error(JSON.stringify({ ok: false, issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }));
      process.exit(1);
    }
    await performInstall(ctx, parsed.data);
    console.log(JSON.stringify({ ok: true }));
    return;
  }

  p.intro(' Elysium CMS einrichten ');
  const input = await p.group(
    {
      siteName: () => p.text({ message: 'Name der Website', placeholder: 'Meine Website', validate: (v) => (v?.trim() ? undefined : 'Bitte gib einen Namen ein') }),
      adminName: () => p.text({ message: 'Dein Name', validate: (v) => (v?.trim() ? undefined : 'Bitte gib einen Namen ein') }),
      email: () => p.text({ message: 'Deine E-Mail (Login)', validate: check(emailSchema) }),
      password: () => askPassword('Passwort (mind. 10 Zeichen)'),
      demoContent: () => p.confirm({ message: 'Beispielseiten anlegen?', initialValue: true }),
    },
    { onCancel: () => bail(Symbol()) },
  );
  const s = p.spinner();
  s.start('Installiere …');
  const data: InstallInput = {
    site: { name: input.siteName, frontendUrl: '' },
    admin: { name: input.adminName, email: input.email, password: input.password },
    demoContent: input.demoContent,
    extensions: [],
  };
  await performInstall(ctx, installInputSchema.parse(data));
  s.stop('Installiert.');
  p.outro(`Fertig! Starte mit „npm run dev“ oder „npm start“ und melde dich als ${input.email} an.`);
}

async function createUser() {
  const ctx = context();
  const roles = ctx.db.prepare('SELECT id, name, description FROM roles ORDER BY is_system DESC, name').all() as {
    id: number;
    name: string;
    description: string;
  }[];
  p.intro(' Benutzer anlegen ');
  const name = bail(await p.text({ message: 'Name', validate: (v) => (v?.trim() ? undefined : 'Pflichtfeld') }));
  const email = bail(await p.text({ message: 'E-Mail', validate: check(emailSchema) })).toLowerCase();
  if (ctx.db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    p.cancel('Diese E-Mail-Adresse wird bereits verwendet.');
    process.exit(1);
  }
  const roleId = bail(
    await p.select({ message: 'Rolle', options: roles.map((r) => ({ value: r.id, label: r.name, hint: r.description })) }),
  );
  const password = await askPassword('Passwort');
  const hash = await hashPassword(password);
  const ts = now();
  const res = ctx.db
    .prepare('INSERT INTO users (email, name, password_hash, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)')
    .run(email, name.trim(), hash, ts, ts);
  ctx.db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(Number(res.lastInsertRowid), roleId);
  ctx.audit(null, 'user.create', 'user', Number(res.lastInsertRowid), `Benutzer ${email} per CLI angelegt`);
  p.outro(`${name} kann sich jetzt anmelden.`);
}

async function resetPassword() {
  const ctx = context();
  p.intro(' Passwort zurücksetzen ');
  const email = (args.find((a) => a.includes('@')) ?? bail(await p.text({ message: 'E-Mail des Kontos', validate: check(emailSchema) }))).toLowerCase();
  const user = ctx.db.prepare('SELECT id, name, is_active FROM users WHERE email = ?').get(email) as { id: number; name: string; is_active: number } | undefined;
  if (!user) {
    p.cancel('Kein Konto mit dieser E-Mail.');
    process.exit(1);
  }
  const password = await askPassword(`Neues Passwort für ${user.name}`);
  const hash = await hashPassword(password);
  // Deaktiviert hat das Konto jemand mit Absicht – wieder aktiv nur auf ausdrücklichen Wunsch
  let activate = args.includes('--activate');
  if (!activate && !user.is_active && process.stdin.isTTY) {
    activate = bail(await p.confirm({ message: `Das Konto von ${user.name} ist deaktiviert. Wieder aktivieren?`, initialValue: false }));
  }
  const { active } = setPasswordFromCli(ctx.db, user.id, hash, activate);
  destroyUserSessions(ctx.db, user.id);
  const revoked = revokeUserTokens(ctx.db, user.id);
  ctx.audit(null, 'auth.password', 'user', user.id, `Passwort per CLI zurückgesetzt${activate && !user.is_active ? ', Konto wieder aktiviert' : ''}${revoked ? ` (${revoked} Agent-/Preview-Tokens widerrufen)` : ''}`);
  const tokens = revoked ? ` ${revoked} Agent-/Preview-Token(s) widerrufen.` : '';
  p.outro(
    active
      ? `Passwort gesetzt, Sperre nach Fehlversuchen aufgehoben und alle Sitzungen beendet.${tokens}`
      : `Passwort gesetzt und alle Sitzungen beendet.${tokens} Das Konto bleibt deaktiviert – wieder aktivieren: im Backend unter Benutzer oder mit „reset-password --activate“.`,
  );
}

async function resetSecurity() {
  const ctx = context();
  p.intro(' Anmeldeschutz zurücksetzen ');
  const email = (args.find((a) => a.includes('@')) ?? bail(await p.text({ message: 'E-Mail des Kontos', validate: check(emailSchema) }))).toLowerCase();
  const user = ctx.db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: number } | undefined;
  if (!user) {
    p.cancel('Kein Konto mit dieser E-Mail.');
    process.exit(1);
  }
  ctx.db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '[]', updated_at = ? WHERE id = ?").run(now(), user.id);
  ctx.db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(user.id);
  destroyUserSessions(ctx.db, user.id);
  const revoked = revokeUserTokens(ctx.db, user.id);
  ctx.audit(null, 'user.reset-security', 'user', user.id, `Anmeldeschutz per CLI zurückgesetzt${revoked ? ` (${revoked} Agent-/Preview-Tokens widerrufen)` : ''}`);
  p.outro(`Authenticator-App und Passkeys entfernt, alle Sitzungen beendet${revoked ? `, ${revoked} Agent-/Preview-Token(s) widerrufen` : ''}. Die Anmeldung geht wieder mit dem Passwort.`);
}

async function exportCmd() {
  const ctx = context();
  const file = exportTarget(args.find((a) => !a.startsWith('--')), { cwd: process.cwd(), dataDir: config.dataDir, docker: inDocker(), writable: writableDir });
  const bundle = exportContent(ctx, { withFiles: args.includes('--files') });
  try {
    fs.writeFileSync(file, JSON.stringify(bundle, null, 2));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS') throw err;
    console.error(`Keine Schreibrechte für ${file}. Gib eine Datei an, in deren Ordner du schreiben darfst – z. B. im Datenordner: npm run cli -- export ${config.dataDir}/export.json`);
    process.exit(1);
  }
  console.log(`Exportiert: ${bundle.pages.length} Seiten, ${bundle.media.length} Dateien → ${file}`);
}

async function importCmd() {
  const opts = importOptions(args);
  const ctx = context();
  const result = await importFromCli(ctx, JSON.parse(fs.readFileSync(opts.file, 'utf8')), opts);
  if (result.backup) console.log(`Vorher gesichert: ${result.backup} (zurückspielen: npm run cli -- restore ${result.backup})`);
  console.log(`Importiert: ${result.pages} Seiten, ${result.elements} Elemente, ${result.media} Dateien, ${result.contentTypes} Inhaltstypen`);
  for (const { text, args } of result.warnings) console.log(`Achtung: ${text.replace(/\{(\d)\}/g, (_, i) => args[Number(i)] ?? '')}`);
  if (result.translationsMoved) console.log(`${result.translationsMoved} Übersetzung(en) hatten eine schon belegte Adresse – sie haben eine neue bekommen und sind jetzt Entwurf.`);
}

/** strip-locations – Standort aus Bildern entfernen, die vor 0.6.1 hochgeladen wurden */
function stripLocationsCmd() {
  const ctx = context();
  const res = stripLocationsFromCli(ctx);
  console.log(`${res.checked} Bilder geprüft, aus ${res.cleaned} den Standort entfernt.${res.failed ? ` ${res.failed} ließen sich nicht prüfen (fehlen oder sind ungewöhnlich aufgebaut).` : ''}`);
  if (res.cleaned) console.log('Hinweis: Browser und Zwischenspeicher (CDN) können die alte Fassung noch eine Weile ausliefern. Ältere Sicherungen enthalten weiterhin die alten Dateien.');
  ctx.db.close();
}

function status() {
  const ctx = context();
  const count = (sql: string) => (ctx.db.prepare(sql).get() as { c: number }).c;
  const installed = ctx.settings.isInstalled();
  console.log(`
  Elysium CMS
  ───────────────────────────────
  Installiert   ${installed ? 'ja' : 'nein'}
  Website       ${installed ? ctx.settings.site().name : '–'}
  Datenbank     ${config.dbFile}
  Seiten        ${count('SELECT COUNT(*) AS c FROM pages')}
  Benutzer      ${count('SELECT COUNT(*) AS c FROM users')}
  Port          ${config.port}
`);
}

const size = (bytes: number) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

async function backupCmd() {
  const ctx = context();
  // `--update`: ruft der Wächter auf, bevor er ein vorbereitetes Update einsetzt
  const b = await ctx.backups.create(process.argv.includes('--update') ? 'update' : 'manual');
  console.log(`Sicherung ${b.name} angelegt und geprüft: ${b.pages} Seiten, ${b.files} Dateien, Datenbank ${size(b.dbBytes)}.\nOrdner: ${ctx.backups.dir}`);
  ctx.db.close();
}

function backupsCmd() {
  const list = listBackups(config);
  if (!list.length) return console.log('Noch keine Sicherungen. Anlegen: npm run cli -- backup');
  for (const b of list) {
    console.log(`  ${b.name}   ${new Date(b.createdAt).toLocaleString('de-DE')}   ${b.kind === 'auto' ? 'automatisch' : b.kind === 'update' ? 'vor Update ' : 'von Hand   '}   ${b.pages} Seiten, ${b.files} Dateien, ${size(b.dbBytes + b.fileBytes)}`);
  }
  console.log('\n  Zurückspielen (Server vorher stoppen): npm run cli -- restore <name>');
}

/** restore <name> [--yes] [--force] – siehe core/restore-cli.ts (lehnt ab, solange der Server läuft) */
async function restoreCmd() {
  process.exitCode = await restoreCommand(args, {
    config,
    confirm: process.stdin.isTTY ? async (message) => bail(await p.confirm({ message, initialValue: false })) : null,
  });
}

/** database [to-mysql | to-sqlite] [--yes] – siehe core/database-cli.ts */
async function databaseCmd() {
  process.exitCode = await databaseCommand(args, {
    config,
    confirm: process.stdin.isTTY ? async (message) => bail(await p.confirm({ message, initialValue: false })) : null,
  });
}

/** update [--check | --rollback] [--yes] – siehe core/update-cli.ts */
async function updateCmd() {
  process.exitCode = await updateCommand(args, {
    config,
    // Rückfrage nur im Terminal; in Skripten braucht es --yes
    confirm: process.stdin.isTTY ? async (message) => bail(await p.confirm({ message, initialValue: false })) : null,
  });
}

function help() {
  console.log(`
  Elysium CMS CLI

  npm run cli -- install            Interaktive Installation im Terminal
  npm run cli -- install --json     Installation aus JSON auf stdin
  npm run cli -- create-user        Benutzer anlegen
  npm run cli -- reset-password [--activate]   Passwort zurücksetzen & Sperre nach Fehlversuchen aufheben
                                    (--activate: auch ein deaktiviertes Konto wieder aktivieren)
  npm run cli -- reset-2fa          Authenticator-App und Passkeys eines Kontos entfernen (Gerät verloren)
  npm run cli -- export [datei] [--files]            Inhalte exportieren (mit Dateien); ohne Datei in den aktuellen
                                    Ordner – im Container oder ohne Schreibrecht dort in den Datenordner
  npm run cli -- import <datei> [--replace] [--parent <id>] [--publish]   Inhalte importieren (--publish: Status beibehalten;
                                    --replace legt vorher eine Sicherung an)
  npm run cli -- backup             Sicherung anlegen (Datenbank + Dateien, geprüft)
  npm run cli -- strip-locations    Standort (GPS) aus Bildern entfernen, die vor 0.6.1 hochgeladen wurden
  npm run cli -- backups            Vorhandene Sicherungen anzeigen
  npm run cli -- restore <name> [--yes]   Sicherung zurückspielen (nur bei gestopptem Server;
                                    --force: auch wenn unter der Adresse etwas antwortet)
  npm run cli -- status             Zustand anzeigen
  npm run cli -- database           Zeigt, welche Datenbank benutzt wird (SQLite, MySQL oder MariaDB)
  npm run cli -- database to-mysql [--yes]    Inhalte von SQLite nach MySQL/MariaDB übertragen (Server vorher beenden)
  npm run cli -- database to-sqlite [--yes]   … und zurück; die Quelle bleibt jeweils unverändert
  npm run cli -- update --check     Nachsehen, ob es eine neue Version gibt
  npm run cli -- update             Neue Version vorbereiten und prüfen (Server vorher beenden),
                                    danach npm start: setzt sie ein, prüft sie, holt sonst die bisherige zurück
  npm run cli -- update --yes       Ohne Rückfrage vorbereiten, auch bei größeren Änderungen
  npm run cli -- update --rollback [--yes]   Rückkehr zur vorherigen Version vorbereiten, danach npm start
`);
}

const commands: Record<string, () => unknown> = {
  install,
  'create-user': createUser,
  'reset-password': resetPassword,
  'reset-2fa': resetSecurity,
  export: exportCmd,
  import: importCmd,
  backup: backupCmd,
  'strip-locations': stripLocationsCmd,
  backups: backupsCmd,
  restore: restoreCmd,
  database: databaseCmd,
  status,
  update: updateCmd,
  help,
};

const run = commands[command] ?? help;
Promise.resolve(run()).catch((err: Error) => {
  console.error(`Fehler: ${err.message}`);
  process.exit(1);
});
