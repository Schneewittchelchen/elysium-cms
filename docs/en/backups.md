---
title: Backups
description: How Elysium CMS backs itself up every day, how to restore a backup, export and import content, and move an installation to another server.
updated: 2026-12-17
---

## The daily backup

Elysium CMS backs itself up: once a day, a backup of the whole installation – the database and all uploaded files – goes to `data/backups/` (or `backups/` in `ELYSIUM_DATA_DIR`). The last 7 are kept.

You find the backups under **Settings → General**, in the section **Backups**:

- **Back up automatically every day** turns the daily backup on or off.
- **Keep** sets how many backups are kept: the last 3, 7, 14, 30 or 60.
- **Back up now** makes one right away.
- The list shows each backup with its date, its kind ("automatic", "before an update" or "manual"), the number of pages and files, its size and its name. **Delete backup** (the bin icon) removes one.

Elysium CMS checks hourly whether the newest backup is older than a day; the first check runs two minutes after the server starts.

From the terminal:

```bash
npm run cli -- backup      # back up now, e.g. before a bigger change
npm run cli -- backups     # list backups
```

> **Warning:** The backups are on the same machine as Elysium CMS. They protect you from mistakes and failed updates, not from a failed server or disk. Copy the `backups/` folder – or the whole data folder – to another machine regularly.

## How a backup works

- **The database** is copied consistently while Elysium CMS keeps running.
- **Uploaded files** never change once uploaded, so they are hard-linked instead of copied. Another backup only costs the space of the database. If hard links are not possible (another drive), files are copied.
- **Every backup is verified** before it counts: the copied database must open and be complete, and every file listed in it must be in the backup. A backup that was interrupted never shows up in the list.

Each backup is a folder named after its time, such as `elysium-20261202-031500`:

| Path | Content |
| --- | --- |
| `elysium.sqlite` | The database: pages, records, users, roles, tokens, settings – including the mail password, AI keys and webhook secrets in plain text |
| `uploads/` | The uploaded files |
| `backup.json` | Date, kind, number of pages and files, sizes, and files that were missing |

A backup does not contain the program, your `.env` or your own extensions. Keep those in Git or copy them separately.

Keep backups as safe as passwords: the database in them holds the passwords and keys entered in the admin in plain text. See [Security](security.md#what-you-should-do-yourself).

### Missing files

If an uploaded file is already missing on disk – deleted by hand, for example – the backup still succeeds. The file is recorded in the backup's `backup.json`, logged as a warning and named in the list under **Settings → General**. So a single lost file does not block the daily backup, updates or **Replace everything** on import.

If the whole uploads folder or a larger part of it is missing (more than 5 files and more than 10 %), the backup fails with a message instead. Usually the drive is not mounted.

### Which backups are kept

Beyond the number you set under **Keep**, the oldest backups are deleted – with two exceptions:

- The backups from before the last two updates always stay. The [update](updating.md) needs them to go back to the previous version.
- The newest backup that still holds a file missing from later backups is never deleted, so the last copy of that file is not lost.

## Backups Elysium CMS makes on its own

| When | What |
| --- | --- |
| Every day | A backup in `backups/`, if **Back up automatically every day** is on |
| Before an update | A backup in `backups/`, shown as "before an update"; if it fails, the update stops without changing anything |
| Before **Replace everything** on import | A backup in `backups/`; if it fails, nothing is imported |
| Before a database migration that rebuilds tables | A copy of the database next to it, `elysium.vor-v<number>.bak.sqlite` |
| Before restoring a backup | The current database next to it, see below |

## Restore a backup

1. Stop the server.
2. Find the name of the backup with `npm run cli -- backups`.
3. Restore it with `npm run cli -- restore <name>`.
4. Start the server again.

```bash
npm run cli -- backups
npm run cli -- restore elysium-20261202-031500
```

- `restore` refuses while Elysium CMS is running. It checks whether the configured address answers – also if the address does not answer in time, and once more after you confirm. Restoring while the server writes to the database could damage it.
- It asks before restoring. `--yes` skips only that question, for scripts.
- `--force` restores even if something answers at the address. Use it only if you are sure another program uses the port.
- The current database is kept next to it as `elysium.vor-<name>.bak.sqlite` (with `-2`, `-3` … on further restores). It includes changes that after a crash were only in the `-wal` file.
- Uploaded files missing on disk come back from the backup. Newer files stay.
- Afterwards, **everyone is signed out**. Accounts, passwords and API tokens are as they were in the backup: whoever has changed a password or deleted a token since then must do it again.
- Cached image sizes are created anew.

The messages of the command line tools are in German.

## Export and import content

Under **Settings → General**, in the section **Export & import**, you can save all pages, content, translations, content types and redirects as one JSON file – for example to bring content from staging to live.

- **Export** downloads the file. With **Include files in export**, the uploaded files are inside too, up to 150 MB of files in total (the server needs roughly four times that in memory while exporting). Above that, Elysium CMS refuses up front: export without files, copy the `uploads` folder to the other server **before** importing, or use a backup. The import finds the files there.
- **Import** takes such a file (up to 512 MB) in one of two modes:
  - **Add (as drafts):** adds the imported pages as drafts, at the top level or under the page you choose in **Where to import?**.
  - **Replace everything:** deletes all pages, content and redirects and replaces them with the import. Elysium CMS makes a backup first.

Notes:

- IDs are assigned anew; links between pages and images in the content are rewritten automatically.
- **Unpublished changes stay unpublished.** The published version of a page goes live, the open changes arrive as open changes. Files exported before 0.10 contain only the working copy: with **Replace everything**, that is what goes live.
- What cannot come along is listed after the import: translations in languages this installation does not have, content of types it does not know (for example because an extension is switched off), missing files and redirects with an invalid target.
- Recipients set for a single form are not part of the file. After **Replace everything**, forms send to the general address until you enter them again.
- Global blocks do not come along. Elements that pointed to a block arrive as ordinary elements with the block's last content.
- If a translated address is already taken (for example when you add your own export again), the imported translation gets a free address and becomes a draft. The result says how many.
- An import file is treated as untrusted: everything in it goes through the same checks as a normal save. Each file inside may be at most 25 MB, like an upload.
- Users, roles and settings are not part of an export.
- Export and import need all the permissions involved and access to the whole page tree.

From the terminal:

```bash
npm run cli -- export backup.json --files
npm run cli -- import backup.json --replace
```

`--replace` makes a backup first, as in the admin; if that fails, nothing changes. `--parent <id>` imports under an existing page, `--publish` keeps the status of the imported pages instead of making them drafts. See [CLI reference](cli.md#export-and-import).

## Move to another server

The data folder holds everything that belongs to your site. To move an installation with users, settings and content:

1. Install Elysium CMS on the new server, with the [installer](installation.md#installer) or [Docker](installation.md#docker), in the same version or a newer one. A newer version updates the database when it starts.
2. Stop Elysium CMS on both servers.
3. Copy the data folder of the old server over the one on the new server. Also copy `.env` (check `ELYSIUM_PUBLIC_URL`, `PORT` and `HOST`) and your own extensions from `extensions/`.
4. Make sure the user Elysium CMS runs as owns the copied files – the database is readable only by that user.
5. Start Elysium CMS on the new server and sign in.

To bring only content over – for example from staging to an installation with its own users – use [export and import](#export-and-import-content) instead.
