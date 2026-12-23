---
title: CLI reference
description: Every command of the Elysium CMS command line – installation, users, passwords, backups, restore, export, import and updates.
updated: 2026-12-23
---

Elysium CMS comes with a command line tool for everything you may need without a browser: setting up, getting back into a locked account, backups and updates. Run it in the project folder:

```bash
npm run cli -- <command> [options]
```

The `--` separates the options of the command from those of npm. The tool reads the same `.env` as the server, so it works on the same database. Its questions and messages are in German.

## Commands

| Command | What it does |
| --- | --- |
| `install` | Set up Elysium CMS in the terminal instead of the setup wizard |
| `install --json` | Set up from JSON on standard input, for scripts |
| `create-user` | Create another user |
| `reset-password [email] [--activate]` | Set a new password and lift a lockout after failed attempts |
| `reset-2fa [email]` | Remove the authenticator app and passkeys of an account (device lost) |
| `export [file] [--files]` | Export content to a JSON file, optionally with the uploaded files |
| `import <file> [--replace] [--parent <id>] [--publish]` | Import content from an export file |
| `backup` | Make a backup now (database and files, verified) |
| `backups` | List the backups |
| `restore <name> [--yes] [--force]` | Restore a backup (only with the server stopped) |
| `strip-locations` | Remove GPS location data from images uploaded before version 0.6.1 |
| `database` | Show which database is in use: SQLite, MySQL or MariaDB |
| `database to-mysql [--yes]`, `database to-sqlite [--yes]` | Move all content to the other [database](database.md#move-your-content) (server stopped) |
| `status` | Show the state of the installation |
| `update --check` | Check whether there is a new version |
| `update [--yes]` | Prepare an update (server stopped); `npm start` then completes it |
| `update --rollback [--yes]` | Prepare going back to the previous version; `npm start` then completes it |
| `help` | List all commands |

An unknown command, or none, shows the list. Commands that fail end with exit code 1.

## Setup and users

### install

```bash
npm run cli -- install
```

Asks for the name of the website, your name, your email (for signing in), a password (twice) and whether to add example pages. It refuses if Elysium CMS is already installed. Frontends and extensions can be set later in the admin.

With `--json`, it reads the same answers as JSON from standard input and prints `{"ok":true}`, or `{"ok":false,"issues":[…]}` with what is wrong. The installer uses this form:

```bash
echo '{
  "site": { "name": "My Website", "frontends": [{ "name": "Live", "url": "https://www.example.com" }] },
  "admin": { "name": "Ada Admin", "email": "ada@example.com", "password": "at-least-10-characters" },
  "demoContent": true,
  "extensions": ["forms"]
}' | npm run cli -- install --json
```

| Key | Meaning |
| --- | --- |
| `site.name` | Name of the website (required) |
| `site.frontends` | Up to 20 frontends as `{ "name", "url" }` |
| `site.framework` | What the website is built with, e.g. `nuxt` – used for the component scaffold |
| `admin.name`, `admin.email`, `admin.password` | The first administrator (required; password at least 10 characters) |
| `demoContent` | Add example pages (default `true`) |
| `extensions` | Bundled extensions to turn on, by folder name (default none) |

### create-user

```bash
npm run cli -- create-user
```

Asks for name, email, role and password. The user can sign in right away. For an invitation by email instead, create the user in the admin under **Users**.

### reset-password

```bash
npm run cli -- reset-password ada@example.com
```

For when you are locked out. Without an email address, it asks for one. It then asks for the new password twice and:

- sets the password and lifts a lockout after failed attempts,
- ends all sessions of the account and revokes its agent and preview tokens,
- makes open reset links and invitations of the account invalid.

A deactivated account stays deactivated: in the terminal you are asked whether to activate it again, and `--activate` does it without asking.

### reset-2fa

```bash
npm run cli -- reset-2fa ada@example.com
```

Removes the authenticator app, its recovery codes and all passkeys of the account, ends its sessions and revokes its agent and preview tokens. Afterwards the person signs in with their password alone and can set up login protection again. Use it when someone has lost their device.

### status

```bash
npm run cli -- status
```

Shows whether Elysium CMS is installed, the name of the website, the path of the database, the number of pages and users, and the port.

## Backups

### backup and backups

```bash
npm run cli -- backup
npm run cli -- backups
```

`backup` makes a backup of the database and the uploaded files and verifies it, as **Back up now** in the admin does. It prints the name and the folder. `backups` lists all backups with name, date, kind (automatic, before an update, manual), pages, files and size.

### restore

```bash
npm run cli -- restore elysium-20261202-031500
```

Restores a backup. Stop the server first – `restore` refuses while Elysium CMS answers at its configured address, and also when it cannot tell.

| Option | Meaning |
| --- | --- |
| `--yes` | Do not ask before restoring (needed in scripts without a terminal) |
| `--force` | Restore even if something answers at the address – only if you are sure it is another program |

The current database is kept next to it as `elysium.vor-<name>.bak.sqlite`. Afterwards everyone is signed out. Details are in [Backups](backups.md#restore-a-backup).

## Content

### export and import

```bash
npm run cli -- export site.json --files
npm run cli -- import site.json --replace
```

`export` writes all pages, content, translations, content types and redirects to a JSON file. Without a file name, it writes `elysium-export-<date>.json` to the current folder. In Docker, or when the current folder is not writable, it writes that file to the data folder (`ELYSIUM_DATA_DIR`, `/data` in the image) instead.

| Option | Meaning |
| --- | --- |
| `--files` | Export: include the uploaded files (up to 150 MB in total) |
| `--replace` | Import: replace all pages, records and redirects. Makes a backup first; if that fails, nothing changes |
| `--parent <id>` | Import: add the pages under the page with this ID. Without it, they go to the top level |
| `--publish` | Import: keep the status of the imported pages and records instead of making them drafts |

Without `--replace`, the import adds the pages as drafts. It prints how many pages, elements, files and content types were imported. See [Export and import content](backups.md#export-and-import-content).

### strip-locations

```bash
npm run cli -- strip-locations
```

Since version 0.6.1, Elysium CMS removes location data from photos on upload. This command removes it from JPG, PNG, WebP and AVIF images uploaded before. Running it again changes nothing. Browsers and CDNs may deliver the old version for a while, and older backups keep the old files.

## Updates

### update

```bash
npm run cli -- update --check     # is there a new version?
npm run cli -- update             # prepare it, with the server stopped
npm start                         # swaps the files and checks the new version
```

`update` runs the same steps as **Update now** in the admin – download, verification, trial run, backup – and leaves the update ready. The next `npm start` takes a fresh backup, swaps the files, checks that the new version comes up, and brings the previous one back if it does not.

| Option | Meaning |
| --- | --- |
| `--check` | Only look whether there is a new version, and whether an update is possible here |
| `--rollback` | Prepare going back to the previous version; `npm start` then completes it |
| `--yes` | Do not ask – for breaking changes in an update, or for restoring the backup on `--rollback` |

- `update` refuses while the server is running, and if an update is already prepared and waits for `npm start`.
- It does not work in Docker, in a clone of the source, without write access to the project folder, or with `ELYSIUM_UPDATE_CHECK=false`. It says which applies.
- If the update changed the structure of the database, `--rollback` also restores the backup from before the update, and asks first.
- Technical details of a failed run are written to `data/update-cli.log`.

See [Updating](updating.md#update-from-the-terminal).

## In Docker

The image runs the server from `/app/server`. Run commands inside the running container like this:

```bash
docker compose exec elysium node --import tsx src/cli.ts status
docker compose exec elysium node --import tsx src/cli.ts backup
```

In the container only `/data` is writable, so `export` without a file name writes there. Copy the file out afterwards:

```bash
docker compose exec elysium node --import tsx src/cli.ts export --files
docker compose cp elysium:/data/elysium-export-2026-12-17.json .
```

`restore` needs the server stopped. Stop the service and run the command in a one-off container with the same volume:

```bash
docker compose stop elysium
docker compose run --rm elysium node --import tsx src/cli.ts restore elysium-20261202-031500 --yes
docker compose start elysium
```

`update` does not apply in Docker; update the image instead, see [Updating](updating.md#docker).
