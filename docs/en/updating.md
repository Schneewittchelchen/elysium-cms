---
title: Updating
description: Update Elysium CMS with one click in the admin, from the terminal or with Docker – with a trial run, a backup and an automatic way back.
updated: 2026-12-17
---

## Update with one click

When a new version is out, **Settings** gets a dot in the sidebar.

1. Open **Settings → Update**. You see the new version and **What's new**, including the notes of versions you skipped.
2. If the version brings breaking changes, read the highlighted notes and confirm that you have read them.
3. Click **Update now**.

You can keep working while the update runs. Elysium CMS then:

1. **Checks** that there is enough free disk space (about three times the size of the project without the data folder).
2. **Downloads** the release from GitHub and checks that it is genuine: the list of files (`manifest.json`) must carry a valid signature, and the archive must match the checksum in that signed list. Nothing is unpacked before that. See [Signed updates](#signed-updates).
3. **Prepares** the new version in a folder next to the running one: unpacks it, checks every file, checks that your Node.js version meets the new version's requirement, copies in your own extensions and `.env`, and installs the dependencies.
4. **Starts the new version on trial** against a fresh copy of your database, on a free port and without side effects (no emails, webhooks, backups or scheduled tasks). It must answer healthily within 60 seconds.
5. **Makes a backup.** Saving is blocked for a few seconds from here on.
6. **Restarts.** The launcher swaps the program files after the server has stopped and starts the new version.

Until step 5, your site runs as usual. If anything fails before the restart, everything prepared is deleted and nothing on the running system has changed. The page tells you what went wrong in plain words; the details are in the server log.

After the restart, Elysium CMS is unreachable for about a minute. The new version must answer within 60 seconds and then keep running for 20 seconds. If it does not, the launcher brings back the previous version – files and database – and starts it again. The result appears under **Settings → Update** and in **Activity**.

### Signed updates

From 0.9 on, every release is signed. The release workflow signs `manifest.json` with an Ed25519 key that only the maintainers hold (`manifest.json.sig`); each version ships the matching public key in `server/release-signing-key.pub`. Before anything is unpacked, Elysium CMS checks the signature with the key of the version that is running, and then checks the archive against the checksum in the signed list. If the signature is missing or does not match, the update stops with *"The update could not be confirmed as a genuine Elysium CMS update"* and nothing changes.

- If `server/release-signing-key.pub` is missing, Elysium CMS installs no updates at all (it fails closed). Put the file back from the release package of your version.
- The update from 0.8 to 0.9 is not checked yet: 0.8 does not know signatures. Every update after 0.9 is.
- `npm run cli -- update` checks the same way.
- When the maintainers change the key, the release that brings the new key is still signed with the old one, so your installation accepts it and checks later updates with the new key. If your installation skips that release and the next one is already signed with the new key, the update stops with the message above: update once by hand as described under [Installed before the update assistant](#installed-before-the-update-assistant-0-5-x-or-older).

### Going back

The previous version is kept. Under **Settings → Update**, **Back to …** returns to it by hand. Your content stays as it is – unless the update changed the structure of the database. Then the backup from before the update is restored too, and everything changed since then is lost; the dialog tells you so before you confirm. Because of that, only administrators (all permissions) can start a return that restores the database; **Manage settings** is enough for one that leaves the database alone.

### Requirements

- Start Elysium CMS with `npm start`. It runs the launcher, which does the swap and the checks. Also use `npm start` in systemd or pm2; see [Running in production](production.md#the-launcher).
- Elysium CMS must be allowed to write to its project folder.
- Looking for new versions must not be turned off (`ELYSIUM_UPDATE_CHECK`).

If one of these is missing, the update page says why and what to do instead.

You need the permission **Change settings** to see **Settings → Update** and to start an update.

## Update from the terminal

```bash
# stop the server first
npm run cli -- update
npm start
```

`npm run cli -- update` runs the same steps as the admin – download, verification, trial run, backup – and prepares the update. The next `npm start` takes a fresh backup, swaps the files, checks the new version and switches back if it does not come up. If the backup fails, nothing is changed.

- The command refuses while the server is running. Stop it, or update in the admin.
- If the new version brings breaking changes, it shows the notes and asks. In scripts without a terminal, confirm with `--yes`.
- `npm run cli -- update --check` only tells you whether there is a new version.
- Technical details of a failed run are in `data/update-cli.log`.

To go back to the previous version:

```bash
npm run cli -- update --rollback
npm start
```

If the update changed the structure of the database, `--rollback` also restores the backup from before the update, and asks first (or takes `--yes`). All options are in the [CLI reference](cli.md#update).

## Docker

Inside a container there is no one-click update; the program files belong to the image. The admin still tells you when a new version is out. Update the image:

```bash
docker compose pull && docker compose up -d
```

Content, uploads and backups stay in the volume. Database migrations run when the new version starts. Before a migration that rebuilds tables, Elysium CMS keeps a copy of the database next to it (`elysium.vor-v<number>.bak.sqlite`). Tools such as Watchtower can do the pull automatically.

## A clone of the source

A Git clone of the Elysium CMS repository updates with Git:

```bash
git pull
npm install
```

The update page shows this instead of the button. Elysium CMS recognises a source checkout by a `.git` folder together with the installer (`packages/create-elysium-cms`), which no release package contains.

## An installation in its own Git repository

You can put your installation under Git yourself, for example to version your own extensions. That is not a clone of the source: it updates with one click like any other installation. The update changes program files, so commit them afterwards.

- **Coming from 0.8:** version 0.8 still treats every folder with `.git` as a source checkout and shows `git pull` instead of the button – and the check is done by the running version. For this one update, move the `.git` folder out of the installation (`mv .git ../my-site.git`), update with one click, then move it back (`mv ../my-site.git .git`) and commit.
- **The admin interface is prebuilt** in `admin/dist`, which the shipped `.gitignore` leaves out. Add the line `!admin/dist/` to your `.gitignore` if a fresh clone of your repository should run without `npm run build`. The update never replaces a `.gitignore` you already have, and going back to the previous version keeps a `.gitignore` you have changed since the update.
- **On Windows**, switch off line-ending conversion for this repository (`git config core.autocrlf false`). Otherwise Git rewrites the program files and the update page lists all of them as changed by hand.

## Things to know

- **Program files changed by hand** are replaced by the new version. The update page lists them before you start. The old versions then sit in `data/updates/previous/`, but only until the next update, which empties that folder. Copy them somewhere else if you want to keep them.
- **Your own extensions** in `extensions/` are never replaced. If a new version brings an extension with the same folder name as one of yours, the update stops before changing anything and names the extension. Give yours a different name – its folder and the `name` inside it – and update again. It then counts as a new extension, so switch it on again under **Settings → Extensions**.
- **Admin tabs that were already open** reload once by themselves on the next page change after an update, with a short notice, so they use the new interface.
- **Node.js:** if a new version needs a newer Node.js than your server runs, the update stops before changing anything and names both versions. Update Node.js first.
- **Pre-releases:** as long as the installed version is a pre-release or older than 1.0, pre-releases are offered as updates too.

## The update check

Elysium CMS looks for new versions on GitHub at most once a day, without sending anything about your installation – no address, no ID, no token. Under **Settings → Update**, **Check for updates** looks right away. Only published releases with a complete release package count.

To turn the check off, set:

```bash
ELYSIUM_UPDATE_CHECK=false
```

Then Elysium CMS makes no requests to GitHub at all, and one-click updates are off. Going back to the previous version still works.

## After the update from 0.8

The update from 0.8 to 0.9 is still carried out by the launcher of 0.8, and that launcher keeps running afterwards. Restart the service once when it suits you (for example `systemctl restart elysium` or `pm2 restart elysium`, or Ctrl+C and `npm start` again). From then on the new launcher carries out updates, with all checks of 0.9. Until the restart, **Settings → Update** shows a note; one-click updates work in the meantime too. See [Running in production](production.md#the-launcher).

## Installed before the update assistant (0.5.x or older)

Older installations do not have the launcher yet, so the first update to a version with the update assistant is done by hand. After that, updates work as described above.

1. **Back up:** `npm run cli -- backup`.
2. **Stop the server** (Ctrl+C, or `systemctl stop …` / `pm2 stop …`).
3. **Download** `elysium-cms-<version>.tar.gz` and `manifest.json` from the [release](https://github.com/Schneewittchelchen/elysium-cms/releases). Optionally check the archive against the `.sha256` file.
4. **Unpack over the project,** keeping `data/`, `.env` and your own extensions – for example with `tar -xzf elysium-cms-<version>.tar.gz --strip-components=1 -C /path/to/your/site`. The package contains neither `data/` nor `.env`; only extensions with the same name as a bundled one are overwritten. Files that no longer exist in the new version are not removed – that does no harm.
5. **Install the dependencies:** `npm ci --omit=dev` in the project folder.
6. **Let the installation know its program files:** copy `manifest.json` to `.elysium/manifest.json` (create the folder). That way the update assistant can tell later which program files were changed by hand.
7. **Start with the launcher:** the new `package.json` runs it as `npm start` (`"start": "node server/launcher.mjs"`). If you start Elysium CMS in systemd or pm2 with a different command, change it to `npm start`. The new `package.json` is named `elysium-cms`; put your own name back in if you like.
8. **Run `npm start`,** then check **Settings → Update** in the admin.
