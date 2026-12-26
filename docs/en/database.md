---
title: Database
description: Elysium CMS stores everything in SQLite by default. How to use MySQL or MariaDB instead, how to move content in both directions, and what to watch out for.
updated: 2026-12-23
---

By default, Elysium CMS keeps everything in SQLite, a single file in the data folder. There is nothing to set up, it is fast, and it is the right choice for almost every website.

Since version 0.10, Elysium CMS can use **MySQL** (8.0.23 or newer) or **MariaDB** (10.11 or newer) instead – for example because your hosting provider or your company runs databases centrally. All features work the same with either.

## Which one?

| | SQLite | MySQL / MariaDB |
| --- | --- | --- |
| Setup | None | A database server and an empty database |
| Speed | Fastest: no network in between | Every query travels to the database server |
| Uploaded files | In the data folder | Also in the data folder – they do not go into the database |
| Backups, one-click updates | Yes | Yes |
| Several Elysium CMS servers on one database | No | No |

Keep the database server close: on the same machine or in the same data centre. Elysium CMS waits for each query, so a database far away makes every page slow.

## Use MySQL or MariaDB

1. Create an empty database and a user that may do everything in it, but nothing elsewhere:

   ```sql
   CREATE DATABASE elysium;
   CREATE USER 'elysium'@'%' IDENTIFIED BY 'a-long-random-password';
   GRANT ALL PRIVILEGES ON elysium.* TO 'elysium'@'%';
   ```

2. Enter the address in `.env`:

   ```bash
   ELYSIUM_DATABASE_URL=mysql://elysium:a-long-random-password@db.example.com:3306/elysium
   ```

   Special characters in the password are written as percent codes, for example `@` as `%40`.

3. **New installation:** start Elysium CMS and continue with the setup. **Existing installation:** move your content first, see below. Elysium CMS refuses to start with an empty MySQL database while your content is still in SQLite, so you never end up with a site that looks empty.

Give Elysium CMS a database of its own. If it already contains other tables, Elysium CMS refuses to set itself up there. Tables that another program adds later are left alone.

### Encryption

The connection is encrypted, and the server must present a valid certificate for the host name in the address – except on `localhost`. That is why the address needs the server's name, not its IP address. If your provider uses its own certificate authority, download its certificate and name the file:

```bash
ELYSIUM_DATABASE_CA=/etc/elysium/database-ca.pem
```

`ELYSIUM_DATABASE_SSL=off` turns encryption off. Use it only in a closed network, such as between two containers on the same Docker host.

## Move your content

Stop Elysium CMS, then run in the project folder:

```bash
npm run cli -- database             # shows which database is in use
npm run cli -- database to-mysql    # SQLite → MySQL/MariaDB
npm run cli -- database to-sqlite   # and back
```

Both directions need `ELYSIUM_DATABASE_URL` in `.env`. After `to-sqlite`, remove it before you start Elysium CMS.

Everything moves: pages, versions, users, passwords, settings, statistics and the data of extensions. When moving to MySQL, every row is read back and compared before the new content counts. The source is never changed, so you can always go back to it.

## Backups and updates

[Backups](backups.md) work as always. A backup contains the database as an SQLite file, whichever database you use, so a backup from MySQL can be restored into SQLite and the other way round. Your database server's own backups do not contain the uploaded files.

[Updates](updating.md) work as always, too: the trial run uses an SQLite copy and never touches your MySQL database. If a new version changes the tables, Elysium CMS builds the new ones next to the old ones, compares them and then switches in one step. The state from before stays in the data folder as `elysium.vor-v<number>-mysql.bak.sqlite`; if there is one already, the new copy gets a number. This needs free space in the database for a second copy of the content.

## If the database is unreachable

Elysium CMS reconnects on its own. Until then, it answers with status 503. On start, it waits up to 30 seconds for the database.

Only one Elysium CMS can use a database at a time; a second server refuses to start. If the network fails and Elysium CMS restarts at the same moment, the database may take up to 90 seconds to notice that the old connection is gone. Start Elysium CMS again after that.

Versions before 0.10 only know SQLite. Once you use MySQL or MariaDB, **Back to the previous version** is therefore not offered if that version is 0.9 or older. To go back anyway, run `database to-sqlite` first.

## For extensions

`ctx.db` is the same with every database: the interface of better-sqlite3 and SQL as SQLite understands it. Elysium CMS translates it for MySQL and MariaDB. What cannot be translated reliably fails with a clear message instead of doing something slightly different:

- SQLite's functions for JSON and dates (`json_extract`, `strftime` …) – read the value and work with it in TypeScript.
- Division with `/`, `REPLACE INTO`, `UPDATE … FROM`, `RETURNING`, `GLOB`, triggers and views.
- `ON CONFLICT … DO UPDATE` with a `WHERE`.

More differences:

- MySQL and MariaDB cannot undo changes to tables. If you create or change a table inside a transaction, everything before it is saved.
- Text in a primary key or a unique index can have up to 768 characters.
- `ON CONFLICT(x) DO UPDATE` is refused if another unique column could conflict as well: MySQL would then change a different row.
- Pass values in the type of the column. MySQL and MariaDB round `1.5` in an `INTEGER` column to `2`, and find the ID `1` when compared with the text `'1abc'`. Written directly into the SQL, compare text columns with text (`token = '0'`, not `token = 0`).
- `PRAGMA foreign_keys = OFF` and other settings that would have no effect are refused. `ALTER TABLE` works as usual, so there is no need to rebuild tables by hand.
- `ROUND()` and `CAST(… AS INTEGER)` can round halves differently, and `SUBSTR()` with a negative start returns nothing if the text is shorter. Do such calculations in TypeScript.
- After inserting several rows at once, `lastInsertRowid` is the ID of the first one.
- `LIKE` ignores case for all letters, not only A–Z: `%ärger%` also finds `ÄRGER`.
- Use lower-case table names. Some servers store them only that way; Elysium CMS then refuses others.
- Deleting a row deletes dependent rows at most 15 levels deep.
