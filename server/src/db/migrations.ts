import fs from 'node:fs';
import type Database from 'better-sqlite3';
import { rebuildWithAutoincrement } from './autoincrement';
import { sourceHash } from '../lib/hash';

interface Migration {
  version: number;
  name: string;
  up?: string;
  /** Zusätzlicher Schritt in Code (läuft in derselben Transaktion wie `up`) */
  run?: (db: Database.Database) => void;
  /** Baut Tabellen um: vorher Sicherung anlegen, Fremdschlüssel währenddessen aus, danach prüfen */
  rebuild?: boolean;
}

const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    up: /* sql */ `
      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE roles (
        id          INTEGER PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        permissions TEXT NOT NULL DEFAULT '[]',
        is_system   INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE users (
        id            INTEGER PRIMARY KEY,
        email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name          TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        is_active     INTEGER NOT NULL DEFAULT 1,
        failed_logins INTEGER NOT NULL DEFAULT 0,
        locked_until  TEXT,
        last_login_at TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );

      CREATE TABLE user_roles (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, role_id)
      );

      CREATE TABLE sessions (
        id           TEXT PRIMARY KEY,
        user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at   TEXT NOT NULL,
        ip           TEXT,
        user_agent   TEXT
      );
      CREATE INDEX sessions_user ON sessions(user_id);

      CREATE TABLE pages (
        id            INTEGER PRIMARY KEY,
        parent_id     INTEGER REFERENCES pages(id) ON DELETE CASCADE,
        sorting       INTEGER NOT NULL DEFAULT 0,
        title         TEXT NOT NULL,
        slug          TEXT NOT NULL,
        kind          TEXT NOT NULL DEFAULT 'page',
        status        TEXT NOT NULL DEFAULT 'draft',
        hidden_in_nav INTEGER NOT NULL DEFAULT 0,
        is_home       INTEGER NOT NULL DEFAULT 0,
        meta          TEXT NOT NULL DEFAULT '{}',
        created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        published_at  TEXT
      );
      CREATE INDEX pages_parent ON pages(parent_id, sorting);

      CREATE TABLE content_types (
        key         TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        icon        TEXT NOT NULL DEFAULT 'Square',
        fields      TEXT NOT NULL DEFAULT '[]',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE content_elements (
        id         INTEGER PRIMARY KEY,
        page_id    INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        type_key   TEXT NOT NULL,
        sorting    INTEGER NOT NULL DEFAULT 0,
        data       TEXT NOT NULL DEFAULT '{}',
        hidden     INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX elements_page ON content_elements(page_id, sorting);
      CREATE INDEX elements_type ON content_elements(type_key);

      CREATE TABLE media (
        id            INTEGER PRIMARY KEY,
        filename      TEXT NOT NULL UNIQUE,
        original_name TEXT NOT NULL,
        mime          TEXT NOT NULL,
        size          INTEGER NOT NULL,
        width         INTEGER,
        height        INTEGER,
        alt           TEXT NOT NULL DEFAULT '',
        created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at    TEXT NOT NULL
      );

      CREATE TABLE api_tokens (
        id           INTEGER PRIMARY KEY,
        name         TEXT NOT NULL,
        token_hash   TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        scope        TEXT NOT NULL DEFAULT 'delivery',
        last_used_at TEXT,
        expires_at   TEXT,
        created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at   TEXT NOT NULL
      );

      CREATE TABLE extensions (
        name       TEXT PRIMARY KEY,
        enabled    INTEGER NOT NULL DEFAULT 0,
        settings   TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE audit_log (
        id         INTEGER PRIMARY KEY,
        user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        action     TEXT NOT NULL,
        entity     TEXT,
        entity_id  TEXT,
        summary    TEXT NOT NULL DEFAULT '',
        ip         TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX audit_created ON audit_log(created_at);
    `,
  },
  {
    version: 2,
    name: 'element settings (schedule, environments, anchor)',
    up: /* sql */ `ALTER TABLE content_elements ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';`,
  },
  {
    version: 3,
    name: 'languages, page schedule, redirects, media focus, page mounts',
    up: /* sql */ `
      ALTER TABLE pages ADD COLUMN publish_at TEXT;
      ALTER TABLE pages ADD COLUMN unpublish_at TEXT;

      CREATE TABLE page_translations (
        page_id    INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        lang       TEXT NOT NULL,
        title      TEXT NOT NULL,
        slug       TEXT NOT NULL,
        meta       TEXT NOT NULL DEFAULT '{}',
        status     TEXT NOT NULL DEFAULT 'draft',
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (page_id, lang)
      );

      CREATE TABLE element_translations (
        element_id INTEGER NOT NULL REFERENCES content_elements(id) ON DELETE CASCADE,
        lang       TEXT NOT NULL,
        data       TEXT NOT NULL DEFAULT '{}',
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (element_id, lang)
      );

      CREATE TABLE redirects (
        id          INTEGER PRIMARY KEY,
        from_path   TEXT NOT NULL UNIQUE,
        to_page_id  INTEGER REFERENCES pages(id) ON DELETE CASCADE,
        to_lang     TEXT NOT NULL DEFAULT '',
        to_url      TEXT,
        status_code INTEGER NOT NULL DEFAULT 301,
        auto        INTEGER NOT NULL DEFAULT 0,
        hits        INTEGER NOT NULL DEFAULT 0,
        last_hit_at TEXT,
        created_at  TEXT NOT NULL
      );

      ALTER TABLE media ADD COLUMN focus_x REAL;
      ALTER TABLE media ADD COLUMN focus_y REAL;

      ALTER TABLE roles ADD COLUMN page_mounts TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 4,
    name: 'content type groups',
    up: /* sql */ `ALTER TABLE content_types ADD COLUMN group_name TEXT NOT NULL DEFAULT '';`,
  },
  {
    version: 5,
    name: 'page versions (working copy vs. live), element conflict detection',
    up: /* sql */ `
      CREATE TABLE page_versions (
        id            INTEGER PRIMARY KEY,
        page_id       INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        number        INTEGER NOT NULL,
        kind          TEXT NOT NULL DEFAULT 'publish',
        note          TEXT NOT NULL DEFAULT '',
        snapshot      TEXT NOT NULL,
        element_count INTEGER NOT NULL DEFAULT 0,
        created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at    TEXT NOT NULL,
        UNIQUE (page_id, number)
      );
      ALTER TABLE pages ADD COLUMN live_version_id INTEGER REFERENCES page_versions(id) ON DELETE SET NULL;
      ALTER TABLE pages ADD COLUMN content_changed INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 6,
    name: 'records (collections) + record permissions',
    up: /* sql */ `
      ALTER TABLE content_types ADD COLUMN kind TEXT NOT NULL DEFAULT 'element';

      CREATE TABLE records (
        id             INTEGER PRIMARY KEY,
        type_key       TEXT NOT NULL,
        data           TEXT NOT NULL DEFAULT '{}',
        published_data TEXT,
        status         TEXT NOT NULL DEFAULT 'draft',
        published_at   TEXT,
        created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );
      CREATE INDEX records_type ON records(type_key, created_at);

      -- Wer Seiten bearbeiten/veröffentlichen darf, darf das auch mit Datensätzen
      UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'records.edit')
        WHERE EXISTS (SELECT 1 FROM json_each(roles.permissions) WHERE value = 'pages.edit');
      UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'records.publish')
        WHERE EXISTS (SELECT 1 FROM json_each(roles.permissions) WHERE value = 'pages.publish');
    `,
  },
  {
    version: 7,
    name: 'pages: restrict to environments (frontends)',
    up: `
      ALTER TABLE pages ADD COLUMN environments TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 8,
    name: 'never reuse ids (AUTOINCREMENT)',
    rebuild: true,
    run: (db) => void rebuildWithAutoincrement(db),
  },
  {
    version: 9,
    name: 'trash for pages and records',
    up: /* sql */ `
      CREATE TABLE trash (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        kind       TEXT NOT NULL,
        title      TEXT NOT NULL,
        info       TEXT NOT NULL DEFAULT '',
        parent_id  INTEGER,
        published  INTEGER NOT NULL DEFAULT 0,
        payload    TEXT NOT NULL,
        deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        deleted_at TEXT NOT NULL
      );
      CREATE INDEX trash_deleted ON trash(deleted_at);
    `,
  },
  {
    version: 10,
    name: 'media folders',
    up: /* sql */ `
      CREATE TABLE media_folders (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_id  INTEGER REFERENCES media_folders(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX media_folders_parent ON media_folders(parent_id);
      ALTER TABLE media ADD COLUMN folder_id INTEGER REFERENCES media_folders(id) ON DELETE SET NULL;
      CREATE INDEX media_folder ON media(folder_id);
    `,
  },
  {
    version: 11,
    name: 'webhooks with delivery log',
    up: /* sql */ `
      CREATE TABLE webhooks (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        url        TEXT NOT NULL,
        events     TEXT NOT NULL DEFAULT '[]',
        secret     TEXT NOT NULL,
        active     INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE webhook_deliveries (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        webhook_id  INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
        event       TEXT NOT NULL,
        ok          INTEGER NOT NULL DEFAULT 0,
        status      INTEGER,
        attempts    INTEGER NOT NULL DEFAULT 1,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error       TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL
      );
      CREATE INDEX webhook_deliveries_hook ON webhook_deliveries(webhook_id, id);
    `,
  },
  {
    version: 12,
    name: 'record versions',
    up: /* sql */ `
      CREATE TABLE record_versions (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        record_id  INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
        number     INTEGER NOT NULL,
        kind       TEXT NOT NULL DEFAULT 'publish',
        data       TEXT NOT NULL,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        UNIQUE (record_id, number)
      );
    `,
  },
  {
    version: 13,
    name: 'optional sign-in protection: authenticator app (TOTP) and passkeys',
    up: /* sql */ `
      ALTER TABLE users ADD COLUMN totp_secret TEXT;
      ALTER TABLE users ADD COLUMN totp_enabled_at TEXT;
      ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
      ALTER TABLE users ADD COLUMN recovery_codes TEXT NOT NULL DEFAULT '[]';

      CREATE TABLE passkeys (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        credential_id TEXT NOT NULL UNIQUE,
        public_key    TEXT NOT NULL,
        alg           INTEGER NOT NULL,
        counter       INTEGER NOT NULL DEFAULT 0,
        rp_id         TEXT NOT NULL,
        name          TEXT NOT NULL,
        transports    TEXT NOT NULL DEFAULT '[]',
        backed_up     INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT NOT NULL,
        last_used_at  TEXT
      );
      CREATE INDEX passkeys_user ON passkeys(user_id);
    `,
  },
  {
    version: 14,
    name: 'comments on pages and elements',
    up: /* sql */ `
      CREATE TABLE comments (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        page_id     INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        -- bewusst ohne Fremdschlüssel: Elemente werden beim Verwerfen/Wiederherstellen neu angelegt (mit derselben Nummer)
        element_id  INTEGER,
        author_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        body        TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX comments_page ON comments(page_id, resolved_at);
    `,
  },
  {
    version: 15,
    name: 'templates and global blocks',
    up: /* sql */ `
      CREATE TABLE templates (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        kind       TEXT NOT NULL DEFAULT 'element',
        elements   TEXT NOT NULL DEFAULT '[]',
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      );
      -- Elemente zeigen über settings.blockId auf einen Block (bewusst ohne Fremdschlüssel: auch eingefrorene Versionen tun das)
      CREATE TABLE blocks (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        type_key     TEXT NOT NULL,
        data         TEXT NOT NULL DEFAULT '{}',
        translations TEXT NOT NULL DEFAULT '{}',
        created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );
    `,
  },
  {
    version: 16,
    name: 'releases: publish several pages and records together',
    up: /* sql */ `
      CREATE TABLE releases (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        note         TEXT NOT NULL DEFAULT '',
        status       TEXT NOT NULL DEFAULT 'open',
        publish_at   TEXT,
        scheduled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        published_at TEXT,
        published_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        error        TEXT NOT NULL DEFAULT '',
        created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at   TEXT NOT NULL
      );
      -- bewusst ohne Fremdschlüssel auf Seiten/Datensätze: Gelöschtes bleibt als „fehlt“ sichtbar, statt still zu verschwinden
      CREATE TABLE release_items (
        release_id INTEGER NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,
        item_id    INTEGER NOT NULL,
        added_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        added_at   TEXT NOT NULL,
        PRIMARY KEY (release_id, kind, item_id)
      );
    `,
  },
  {
    version: 17,
    name: 'visits: visitor statistics without cookies',
    up: /* sql */ `
      CREATE TABLE visit_days (
        day      TEXT PRIMARY KEY,
        views    INTEGER NOT NULL DEFAULT 0,
        visitors INTEGER NOT NULL DEFAULT 0
      );
      -- page_id bewusst ohne Fremdschlüssel: Die Zahlen einer gelöschten Seite bleiben unter ihrer Adresse stehen
      CREATE TABLE visit_pages (
        day      TEXT NOT NULL,
        path     TEXT NOT NULL,
        page_id  INTEGER,
        views    INTEGER NOT NULL DEFAULT 0,
        visitors INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, path)
      );
      CREATE INDEX idx_visit_pages_page ON visit_pages(page_id, day);
      CREATE TABLE visit_sources (
        day      TEXT NOT NULL,
        source   TEXT NOT NULL,
        visitors INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, source)
      );
      -- Nur für den laufenden Tag: Fingerabdrücke aus einem täglich wechselnden Zufallswert, am Folgetag gelöscht
      CREATE TABLE visit_seen (
        day     TEXT NOT NULL,
        visitor TEXT NOT NULL,
        path    TEXT NOT NULL,
        PRIMARY KEY (day, visitor, path)
      );
      CREATE TABLE visit_salt (
        day  TEXT PRIMARY KEY,
        salt TEXT NOT NULL
      );
    `,
  },
  {
    version: 18,
    name: 'visits: devices, entries, campaigns, events, bounce and duration',
    up: /* sql */ `
      -- Eine Tabelle für alles, was je Tag und Wert gezählt wird (Herkunft, Gerät, Browser, Einstiegsseite, Ereignis …)
      CREATE TABLE visit_facts (
        day   TEXT NOT NULL,
        kind  TEXT NOT NULL,
        value TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, kind, value)
      );
      INSERT INTO visit_facts (day, kind, value, count) SELECT day, 'source', source, visitors FROM visit_sources;
      DROP TABLE visit_sources;
      ALTER TABLE visit_days ADD COLUMN bounces INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE visit_days ADD COLUMN duration INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE visit_seen ADD COLUMN hits INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE visit_seen ADD COLUMN last_at INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 19,
    name: 'visits: remember whether device and browser of a visitor were counted',
    up: /* sql */ `
      -- 0 = vor der Erweiterung gezählt: Gerät, Browser, System und Sprache werden beim nächsten Aufruf nachgeholt
      ALTER TABLE visit_seen ADD COLUMN known INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 20,
    name: 'users: language of the admin interface',
    up: /* sql */ `
      -- Kürzel der Oberflächensprache (de, en …); leer = Deutsch
      ALTER TABLE users ADD COLUMN ui_language TEXT;
    `,
  },
  {
    version: 21,
    name: 'element translations: remember the original they were made from',
    up: /* sql */ `
      -- Fingerabdruck des Originals beim Übersetzen; weicht er später ab, wurde das Original seitdem geändert
      ALTER TABLE element_translations ADD COLUMN source_hash TEXT;
    `,
    // Vorhandene Übersetzungen gelten als aktuell: Ausgangspunkt ist das Original, wie es jetzt ist
    run: (db) => {
      const rows = db.prepare('SELECT t.element_id, t.lang, e.data FROM element_translations t JOIN content_elements e ON e.id = t.element_id').all() as { element_id: number; lang: string; data: string }[];
      const set = db.prepare('UPDATE element_translations SET source_hash = ? WHERE element_id = ? AND lang = ?');
      for (const r of rows) set.run(sourceHash(r.data), r.element_id, r.lang);
    },
  },
  {
    version: 22,
    name: 'templates: remember the page they were saved from and whether they are shared',
    up: /* sql */ `
      -- Seite, aus der die Vorlage stammt (für Seitenbereiche); leer = vor dieser Version gespeichert.
      -- Bewusst ohne Fremdschlüssel: Seiten aus dem Papierkorb kommen mit derselben ID zurück.
      ALTER TABLE templates ADD COLUMN source_page_id INTEGER;
      -- 1 = von jemandem ohne Seitenbereich gespeichert → für alle sichtbar; 0 = nur im Bereich; leer = vor dieser Version
      ALTER TABLE templates ADD COLUMN shared INTEGER;
    `,
  },
  {
    version: 23,
    name: 'release items: look up the releases of a page or record quickly',
    up: /* sql */ `
      -- Beim Speichern jeder Seite/jedes Datensatzes wird gefragt, ob er in einer geplanten Veröffentlichung steckt
      CREATE INDEX release_items_item ON release_items(kind, item_id);
    `,
  },
  {
    version: 24,
    name: 'mail: one-time links for password reset and invitations',
    up: /* sql */ `
      -- Links aus Mails (Passwort zurücksetzen, Einladung): gespeichert nur der SHA-256 des Tokens, gültig bis expires_at, nur einmal
      CREATE TABLE auth_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('reset','invite')),
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX auth_links_user ON auth_links(user_id, kind);
      -- Eingeladen, Passwort noch nicht gesetzt (wird beim Setzen geleert)
      ALTER TABLE users ADD COLUMN invited_at TEXT;
    `,
  },
  {
    version: 25,
    name: 'tours: which guided tours a user has seen',
    up: /* sql */ `
      -- Führungen durch die Oberfläche (JSON): {"seen":["pages",…],"offers":false} – leer = noch nichts gesehen, Angebote an
      ALTER TABLE users ADD COLUMN tours TEXT;
      -- Wer sich schon einmal angemeldet hat, kennt sich aus: keine Angebote (einschaltbar unter „Mein Konto“).
      -- Neue Konten und Eingeladene, die noch nie da waren, bekommen sie.
      UPDATE users SET tours = '{"offers":false,"seen":[]}' WHERE last_login_at IS NOT NULL;
    `,
  },
  {
    version: 26,
    name: 'roles: statistics get their own permission',
    // Die Statistiken hingen bisher an „Seiten ansehen“ – wer sie sehen durfte, behält sie; abwählen lässt es sich je Rolle
    run: (db) => {
      const roles = db.prepare('SELECT id, permissions FROM roles').all() as { id: number; permissions: string }[];
      const update = db.prepare('UPDATE roles SET permissions = ? WHERE id = ?');
      for (const role of roles) {
        let list: unknown;
        try {
          list = JSON.parse(role.permissions);
        } catch {
          continue;
        }
        if (!Array.isArray(list) || !list.includes('pages.view') || list.includes('stats.view')) continue;
        update.run(JSON.stringify([...list, 'stats.view']), role.id);
      }
    },
  },
  {
    version: 27,
    name: 'roles: the help assistant gets its own permission',
    // Bis 0.8 durfte jede angemeldete Person den Hilfs-Assistenten (Extension „ai-pages“) fragen; jetzt hängt er an einem
    // eigenen Recht. Damit nach dem Update niemand etwas verliert, bekommt es jede bestehende Rolle – einmal: Wer es
    // danach einer Rolle wegnimmt, bekommt es nicht zurück (die Migration ist in schema_migrations vermerkt).
    run: (db) => {
      const roles = db.prepare('SELECT id, permissions FROM roles').all() as { id: number; permissions: string }[];
      const update = db.prepare('UPDATE roles SET permissions = ? WHERE id = ?');
      for (const role of roles) {
        let list: unknown;
        try {
          list = JSON.parse(role.permissions);
        } catch {
          continue;
        }
        if (!Array.isArray(list) || list.includes('*') || list.includes('ext.ai-pages.help')) continue;
        update.run(JSON.stringify([...list, 'ext.ai-pages.help']), role.id);
      }
    },
  },
];

/** Vor einem Tabellenumbau eine vollständige Kopie der Datenbank ablegen (nur wenn schon Daten da sind). */
function backupBefore(db: Database.Database, version: number) {
  if (!db.name || db.name === ':memory:' || db.memory) return;
  const hasData = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get() && db.prepare('SELECT 1 FROM users LIMIT 1').get();
  if (!hasData) return;
  const target = db.name.replace(/\.sqlite$/, '') + `.vor-v${version}.bak.sqlite`;
  if (fs.existsSync(target)) return;
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
}

/** Bringt die Datenbank auf den neuesten Stand – mit `upTo` nur bis zu dieser Version (für Tests, die eine ältere nachbauen) */
export function migrate(db: Database.Database, upTo = Infinity) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );
  for (const m of migrations) {
    if (applied.has(m.version) || m.version > upTo) continue;
    if (m.rebuild) {
      backupBefore(db, m.version);
      // DROP TABLE würde sonst die ON-DELETE-Regeln auslösen; lässt sich nur außerhalb einer Transaktion umschalten
      db.pragma('foreign_keys = OFF');
    }
    try {
      db.transaction(() => {
        if (m.up) db.exec(m.up);
        m.run?.(db);
        if (m.rebuild) {
          const broken = db.pragma('foreign_key_check') as unknown[];
          if (broken.length) throw new Error(`Migration ${m.version}: Fremdschlüssel verletzt (${JSON.stringify(broken.slice(0, 3))}) – nichts geändert.`);
        }
        db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, new Date().toISOString());
      })();
    } finally {
      if (m.rebuild) db.pragma('foreign_keys = ON');
    }
  }
}
