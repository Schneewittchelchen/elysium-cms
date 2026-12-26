import { loadConfig } from './config';
import { buildApp } from './app';

const config = loadConfig();
const { app, ctx } = await buildApp(config);

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

const base = `http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`;
// Im Container oder hinter einem Proxy ist die öffentliche Adresse die richtige – nicht der interne Port
const adminUrl = config.production ? `${(config.publicUrl ?? base).replace(/(?<!\/)\/+$/, '')}/admin/` : 'http://localhost:5173/admin/';

if (config.production && !config.publicUrl) {
  app.log.warn('ELYSIUM_PUBLIC_URL ist nicht gesetzt – Medien-URLs werden aus dem Host-Header abgeleitet. Für Produktion bitte setzen.');
}

// Nach dem Update von 0.8 läuft der alte Wächter weiter – ein Neustart des Dienstes holt den neuen (siehe config.ts)
if (config.launcher && config.launcherOutdated) {
  app.log.warn('Der Wächter (npm start) stammt noch von vor Version 0.9. Bitte den Dienst einmal neu starten, damit künftige Updates der neue Wächter einspielt. Updates mit einem Klick gehen auch so.');
}

if (ctx.install.token) {
  const line = '─'.repeat(64);
  console.log(`\n${line}\n  Elysium CMS ist noch nicht installiert.\n\n  Öffne den Installations-Wizard:\n  ${adminUrl}install?token=${ctx.install.token}\n\n  Der Token schützt die Installation vor Fremden und gilt nur\n  bis zum Abschluss des Wizards.\n${line}\n`);
} else {
  console.log(`\n  Elysium CMS läuft.  Backend: ${adminUrl}   Delivery: ${base}/page\n`);
}

// Ein vergessenes „await“ in einer Extension (z. B. vor ctx.post) soll nicht das ganze CMS beenden. Erst ab hier: Was beim
// Start schiefgeht, beendet ihn weiterhin – darauf verlassen sich der Wächter und der Probelauf eines Updates.
process.on('unhandledRejection', (err) => app.log.error({ err }, 'Unbehandelter Fehler – vermutlich in einer Extension'));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    app.close().then(() => process.exit(0));
  });
}
