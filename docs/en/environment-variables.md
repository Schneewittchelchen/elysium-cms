---
title: Environment variables
description: Every environment variable Elysium CMS, its launcher, the installer and the Docker image read – with default and meaning.
updated: 2026-12-24
---

Elysium CMS reads its settings from environment variables. They can also live in a `.env` file in the project folder; it is loaded on every start, by the server, the launcher and the command line tool. Variables already set in the environment win over `.env`.

```bash
# .env
PORT=4000
HOST=127.0.0.1
ELYSIUM_PUBLIC_URL=https://cms.example.com
ELYSIUM_TRUST_PROXY=loopback
```

Restart Elysium CMS after changing a variable.

## Server

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4000` | Port of the server |
| `HOST` | `127.0.0.1` | Address the server listens on. The default makes it reachable only from the same machine; `0.0.0.0` listens on all addresses |
| `NODE_ENV` | – | Elysium CMS runs in production mode unless `NODE_ENV` is exactly `development` or `test` – also when it is empty or set to something else, such as `staging`. `npm run dev` sets `development`. In production, webhooks cannot reach internal addresses and, by default, the admin cannot create extension skeletons. `test` or `development` allows `ELYSIUM_UPDATE_FEED` |
| `LOG_LEVEL` | `info` | Detail of the server log: `debug`, `info`, `warn`, `error` … |
| `ELYSIUM_EXTENSIONS_DIR` | `./extensions` | Folder of the extensions |
| `ELYSIUM_INSTALL_TOKEN` | random | Fixed token for the setup wizard, e.g. for automated deployments. Without it, a random token is printed in the server log |
| `ELYSIUM_ALLOW_SCAFFOLD` | development: on, production: off | `true` lets the admin create new extensions in the extension folder: the skeleton, and extensions written by the AI after approval (**Settings → Extensions → Create your own**); `false` forbids it. Has no effect in the Docker image, where the extension folder is read-only |
| `ELYSIUM_COOKIE_NAME` | `elysium_session_<PORT>` | Name of the session cookie. Over HTTPS it gets the prefix `__Host-` |

## URLs and proxy

| Variable | Default | Meaning |
| --- | --- | --- |
| `ELYSIUM_PUBLIC_URL` | – | Public address of the CMS, e.g. `https://cms.example.com`. Used for absolute media URLs, links in emails and the setup link in the log. Passkeys work only at this address. Set it in production; without it, the server logs a warning and derives media URLs from the request |
| `ELYSIUM_TRUST_PROXY` | `false` | Which proxies' `X-Forwarded-*` headers to believe. `true`: proxies on the same machine or in a private network. `loopback`: only the same machine. Or a comma-separated list of addresses or networks. See [Running in production](production.md#behind-a-reverse-proxy) |
| `ELYSIUM_WEBHOOKS_ALLOW_PRIVATE` | `false` | `true` lets webhooks, requests of extensions through `ctx.post`, the link check and AI providers reach addresses in the internal network in production. In development, they always can |

## Data and backups

| Variable | Default | Meaning |
| --- | --- | --- |
| `ELYSIUM_DATA_DIR` | `./data` | Folder for the database (`elysium.sqlite`), uploads, backups and update files. A relative path is resolved from the `server` folder |
| `ELYSIUM_DATABASE_URL` | – | Use MySQL or MariaDB instead of SQLite: `mysql://user:password@host:3306/database`. See [Database](database.md) |
| `ELYSIUM_DATABASE_SSL` | `on`, except to `localhost` | `off` turns off encryption to the database server – only in a closed network |
| `ELYSIUM_DATABASE_CA` | – | File with the certificate of your database provider's own certificate authority |

Backups always go to `backups/` inside this folder. How many are kept and whether the daily backup runs is set in the admin; see [Backups](backups.md).

## Updates

| Variable | Default | Meaning |
| --- | --- | --- |
| `ELYSIUM_UPDATE_CHECK` | `true` | `false` turns off looking for new versions – no requests to GitHub. One-click updates are then off as well |
| `ELYSIUM_UPDATE_FEED` | – | **Testing only:** read releases from this JSON file instead of GitHub. Takes effect only with `NODE_ENV=test` or `NODE_ENV=development` (`npm run dev` sets `development`). That lets you check the update page and the release list – a one-click update itself does not run there, because it needs the watchdog (`npm start`), which always runs in production mode and reads releases from GitHub only. The installer reads it too and then prints a warning |

## Email

Once `ELYSIUM_SMTP_HOST` is set, all mail server values and the sender come from the environment, and the email settings in the admin no longer apply. See [Email](email.md#configure-with-environment-variables).

| Variable | Default | Meaning |
| --- | --- | --- |
| `ELYSIUM_SMTP_HOST` | – | Outgoing mail server, e.g. `smtp.example.com` |
| `ELYSIUM_SMTP_PORT` | `587` (`465` with `tls`, `25` with `none`) | Port of the mail server |
| `ELYSIUM_SMTP_SECURE` | `tls` on port 465, otherwise `starttls` | `starttls`, `tls` or `none`. `none` only for a mail server on the same machine or Docker network; unknown values count as not set |
| `ELYSIUM_SMTP_USER` | – | Username at the mail server; leave it out if the server needs no sign-in |
| `ELYSIUM_SMTP_PASSWORD` | – | Password at the mail server |
| `ELYSIUM_MAIL_FROM` | – | Sender, e.g. `cms@example.com` or `Elysium <cms@example.com>`. Required, otherwise email counts as not set up |

## AI

These are read by the bundled **ai-pages** extension (the AI page assistant). Keys can also be entered in the admin under **Settings → AI**; a key entered there is used first. See [AI assistant](ai-assistant.md).

| Variable | Default | Meaning |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | – | Key for the Anthropic API. `ANTHROPIC_AUTH_TOKEN` is read if it is not set |
| `OPENAI_API_KEY` | – | Key for the OpenAI API |
| `GEMINI_API_KEY` | – | Key for Google Gemini. `GOOGLE_API_KEY` is read if it is not set |
| `ELYSIUM_CLAUDE_BIN` | found automatically | Path to the Claude Code program, if it is installed in an unusual place. On Windows, `claude.exe` and the npm starter `claude.cmd` are found automatically |
| `ELYSIUM_CODEX_BIN` | found automatically | Path to the Codex program, if it is installed in an unusual place |
| `CODEX_HOME` | `~/.codex` | Codex's own folder; Elysium CMS reads the list of Codex models from it |

## Installer

Read by `create-elysium-cms`, the [installer](installation.md#installer).

| Variable | Default | Meaning |
| --- | --- | --- |
| `ELYSIUM_TEMPLATE` | – | Path to a copy of the Elysium CMS repository to install from, if the installer cannot find the version it was delivered with |
| `ELYSIUM_UPDATE_FEED` | – | **Testing only,** as above: read releases from a JSON file (with `NODE_ENV=test` or `development`) |
| `ELYSIUM_INSTALLER_SKIP_NPM` | – | **Testing only:** `1` skips the npm steps and only prints the commands |
| `ELYSIUM_PACK_DIRTY` | – | For `npm run pack:installer` in the repository: `1` packs the installer even with uncommitted changes |

## Set by Elysium CMS itself

You do not set these; they are listed so you know what they are when you see them.

| Variable | Set by | Meaning |
| --- | --- | --- |
| `ELYSIUM_LAUNCHER` | `npm start` | `1`: the server runs under the launcher, so one-click updates are possible |
| `ELYSIUM_LAUNCHER_VERSION` | `npm start` | Version of the launcher (`2` since 0.9). Missing: the launcher is from before 0.9 and the service should be restarted once |
| `ELYSIUM_DOCKER` | The Docker image | `1`: the server runs in a container; updates go through the image |
| `ELYSIUM_TRIAL` | The update | `1`: the trial run of a new version, against a copy of the database and without side effects |
| `ELYSIUM_SKIP_ENV_FILE` | The update, tests | `1`: do not load `.env` |
| `ELYSIUM_SKIP_ADMIN_BUILD` | Tests | `1`: build a release package without building the admin interface |

## Docker image

The image sets these defaults; override them in `docker-compose.yml` under `environment`:

| Variable | Value in the image |
| --- | --- |
| `NODE_ENV` | `production` |
| `HOST` | `0.0.0.0` |
| `PORT` | `4000` |
| `ELYSIUM_DATA_DIR` | `/data` |
| `ELYSIUM_DOCKER` | `1` |

The bundled `docker-compose.yml` also sets `ELYSIUM_PUBLIC_URL: http://localhost:4000`. Change it to the address people use before you send email.

## Older names

Elysium CMS used to be called "Mediend". Variables with the old prefix `MEDIEND_` still work, as long as the matching `ELYSIUM_` variable is not set: `MEDIEND_DATA_DIR` counts as `ELYSIUM_DATA_DIR`, and so on.
