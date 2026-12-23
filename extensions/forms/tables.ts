import type { ExtensionContext } from '@elysium/server/extension';
import { readObject, deliveryPrivate } from './common';

/** Tabellen der Formulare anlegen und auf den heutigen Stand bringen */
export function createTables(ctx: ExtensionContext) {
  // Gab es die Tabelle schon (Update einer bestehenden Installation) – oder entsteht sie gerade neu?
  const existed = !!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ext_forms_submissions'").get();
  ctx.db.exec(`
    CREATE TABLE IF NOT EXISTS ext_forms_submissions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      element_id INTEGER NOT NULL,
      page_id    INTEGER NOT NULL,
      page_title TEXT NOT NULL,
      data       TEXT NOT NULL,
      is_read    INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);
  // Seit 2.0: zu welchem Formular eine Einsendung gehört (der Name, wie er beim Absenden hieß)
  const columns = (ctx.db.prepare("SELECT name FROM pragma_table_info('ext_forms_submissions')").all() as { name: string }[]).map((c) => c.name);
  if (!columns.includes('form_id')) ctx.db.exec('ALTER TABLE ext_forms_submissions ADD COLUMN form_id INTEGER');
  if (!columns.includes('form_name')) ctx.db.exec("ALTER TABLE ext_forms_submissions ADD COLUMN form_name TEXT NOT NULL DEFAULT ''");
  // Seit 2.1: Spamverdacht (gespeichert, aber nicht gemailt) – und schnelles Zählen für die Limits je Stunde
  if (!columns.includes('spam')) {
    ctx.db.transaction(() => {
      // Update von einer Fassung vor 2.1 (bis Elysium CMS 0.8): Damals nahmen Formulare Einsendungen aus dem Browser
      // auch ohne API-Token an, wenn die Auslieferung nicht öffentlich ist. Das bleibt so – sonst kämen nach dem Update
      // auf solchen Websites keine Nachrichten mehr an. Die strengere Einstellung schaltet der Betreiber selbst ein
      // (Hinweis im Bereich „Formulare“). Neue Installationen bekommen gleich die strenge Voreinstellung.
      if (existed) {
        if (deliveryPrivate(ctx)) {
          const row = ctx.db.prepare('SELECT settings FROM extensions WHERE name = ?').get(ctx.name) as { settings: string } | undefined;
          const current = readObject(row?.settings);
          if (row && current.acceptWithoutToken == null) {
            ctx.db.prepare('UPDATE extensions SET settings = ? WHERE name = ?').run(JSON.stringify({ ...current, acceptWithoutToken: true }), ctx.name);
          }
          ctx.log.info('Formulare: Die Auslieferung ist nicht öffentlich – Einsendungen ohne API-Token werden wie bisher angenommen (Einstellungen der Extension).');
        }
      }
      ctx.db.exec('ALTER TABLE ext_forms_submissions ADD COLUMN spam INTEGER NOT NULL DEFAULT 0');
    })();
  }
  ctx.db.exec('CREATE INDEX IF NOT EXISTS ext_forms_submissions_created ON ext_forms_submissions (created_at)');
  // Eigene Empfänger je Formular – nicht am Formular selbst, damit nur pflegt, wer Einsendungen sehen darf
  ctx.db.exec('CREATE TABLE IF NOT EXISTS ext_forms_recipients (form_id INTEGER PRIMARY KEY, emails TEXT NOT NULL)');
}
