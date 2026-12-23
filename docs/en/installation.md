---
title: Installation
description: Install Elysium CMS with the installer, with Docker or from a clone of the repository, and sign in for the first time.
updated: 2026-12-17
---

## Requirements

- **Node.js 22** or newer – or **Docker** instead.
- macOS, Linux or Windows.
- No database server. Elysium CMS stores everything in SQLite, a single file in the `data/` folder. [MySQL or MariaDB](database.md) is optional.
- For the installer: npm (it comes with Node.js) and an internet connection.

There are three ways to install:

| Way | Use it for |
| --- | --- |
| [Installer](#installer) | Most installations: a server, your own computer, a VPS |
| [Docker](#docker) | A NAS, a container platform, or if you already run everything in Docker |
| [Clone the repository](#clone-the-repository) | Working on Elysium CMS itself |

## Installer

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site
```

`my-site` is the project folder. It must not exist yet or must be empty. `--allow-git=all` is needed because npm 12 and newer only install packages straight from GitHub when you allow it.

The installer asks its questions in German. In this order:

1. The project folder, if you did not pass one.
2. The name of the website.
3. The port of the backend. It suggests `4000`, or the next free port if something already runs there.
4. Whether to add a ready-made website: **Nuxt** (preselected), **Next.js**, **React**, **Vue**, **Angular**, or none. See [Website starters](starters.md).
5. The addresses of your frontends, all optional: Live and Staging, and Dev if you did not pick a starter.
6. Your admin account: name, email and password (at least 10 characters, not too simple).
7. Whether to add example pages (recommended for trying things out).
8. Which bundled extensions to turn on: **forms** (preselected) and **ai-pages**, the AI page assistant. You can change this later under **Settings → Extensions**.

It shows a summary and starts after you confirm. Then it:

1. Downloads the latest released version, checks its [signature](updating.md#signed-updates) and checksum and unpacks it into the project folder. The release package comes with the admin interface already built and with a list of its files (`.elysium/manifest.json`), which the [update assistant](updating.md) uses later.
2. Writes `.env` and `.gitignore` (see [What you have afterwards](#what-you-have-afterwards)).
3. If you picked a starter: copies it into a folder next to your project (`my-site-frontend`), points it at your CMS and gives it a fixed development port (from 3000, Angular from 4200).
4. Installs the dependencies, also those of the website.
5. Sets up the database with your answers. With a starter, the website is registered in the CMS as the frontend "Dev", together with its framework.
6. Shows the next steps and asks whether to start Elysium CMS now. If you say yes, it runs `npm start` and opens the sign-in page in your browser.

If the dependencies of the website cannot be installed, the CMS is still set up; run `npm install` in the website folder later.

### When no release can be downloaded

If no release package can be downloaded (offline, GitHub's rate limit, or no release published yet), the installer says so and offers to install the version it was delivered with instead. Unattended, it does so automatically and prints a warning. That installation works the same; only the first update cannot tell whether program files were changed by hand.

`--from-source` skips the download and installs the delivered version right away. It is meant for development and tests. Run from a Git checkout, it copies only the files Git tracks, so local files such as `.env.local` or exports stay behind; without Git, every `.env` file is left out.

### Unattended installation

For CI and servers, put the answers in a JSON file:

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site --config install.json --no-start
```

```json
{
  "site": {
    "name": "My Website",
    "frontends": [{ "name": "Live", "url": "https://www.example.com" }]
  },
  "port": 4000,
  "admin": { "name": "Ada Admin", "email": "ada@example.com", "password": "at-least-10-characters" },
  "demoContent": true,
  "extensions": ["forms"],
  "starter": "nuxt"
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `site.name` | `Meine Website` | Name of the website |
| `site.frontends` | `[]` | Frontends as `{ "name", "url" }`; the URL must start with `http://` or `https://` |
| `port` | `4000` | Port of the backend |
| `admin.name`, `admin.email`, `admin.password` | – | Required. The password needs at least 10 characters |
| `demoContent` | `true` | Add example pages |
| `extensions` | `[]` | Bundled extensions to turn on, e.g. `forms`, `ai-pages` |
| `starter` | – | `nuxt`, `next`, `react`, `vue` or `angular` adds a ready-made website in `my-site-frontend` |
| `dir` | `elysium-site` | Project folder, if you do not pass one on the command line |

An unknown `starter` or a missing admin value stops the installer before it creates anything.

### Installer options

| Option | Meaning |
| --- | --- |
| `<folder>` | Project folder. Without it, the installer asks (default `elysium-site`) |
| `--config <file>` | Take all answers from a JSON file instead of asking |
| `--start` | With `--config`: start Elysium CMS at the end. Unattended installations do not start by default |
| `--no-start` | With `--config`: do not start Elysium CMS at the end, even if `--start` is given |
| `--from-source` | Install the version the installer was delivered with, without downloading a release |

## Docker

```bash
curl -O https://raw.githubusercontent.com/Schneewittchelchen/elysium-cms/main/docker-compose.yml
docker compose up -d
docker compose logs elysium    # shows the link to the setup wizard
```

Open the link from the logs, create your admin account, done. The link contains a token, so nobody who stumbles upon the address can make themselves admin.

The image `ghcr.io/schneewittchelchen/elysium-cms` is built for amd64 and arm64, so it also runs on a Raspberry Pi and most NAS. It runs Elysium CMS as an unprivileged user with `HOST=0.0.0.0`, `PORT=4000` and `ELYSIUM_DATA_DIR=/data`. The program files belong to another user and cannot be changed by the server; only `/data` is writable. The database, uploads and backups live in the volume `elysium-data` (`/data` in the container) and survive updates. A health check against `/api/meta` is built in.

`docker-compose.yml` publishes the port only on the machine itself (`127.0.0.1:4000:4000`): open `http://localhost:4000` there, or put a reverse proxy on the same machine in front of it. To reach the CMS from other machines without a proxy, for example on a NAS in your home network, change the line to `"4000:4000"`. The file also starts the container without extra Linux rights (`no-new-privileges`, `cap_drop: ALL`).

Set `ELYSIUM_PUBLIC_URL` in `docker-compose.yml` to the address people use to reach the CMS. The setup link in the logs and the links in emails point there. The file sets `http://localhost:4000`, which is fine for trying it out but not for sending email. The commented lines in the file show the settings for a reverse proxy, AI keys and email; see [Running in production](production.md#docker-in-production).

Without Compose:

```bash
docker run -d --name elysium -p 127.0.0.1:4000:4000 -v elysium-data:/data \
  --security-opt no-new-privileges:true --cap-drop ALL \
  -e ELYSIUM_PUBLIC_URL=http://localhost:4000 ghcr.io/schneewittchelchen/elysium-cms:latest
```

To build the image yourself from a clone of the repository:

```bash
docker build -t elysium-cms .
```

## Clone the repository

```bash
git clone https://github.com/Schneewittchelchen/elysium-cms.git
cd elysium-cms
npm install
npm run dev
```

On first start, the server console prints a link to the setup wizard. The console messages are in German, for example:

```
  Öffne den Installations-Wizard:
  http://localhost:5173/admin/install?token=Xy3…
```

The token protects the installation. It expires once setup is done. To set up from the terminal instead, run `npm run cli -- install`.

| Process | URL | Purpose |
| --- | --- | --- |
| Server | `http://localhost:4000` | Delivery API and admin API |
| Admin (Vite) | `http://localhost:5173/admin/` | Admin interface with hot reload |

To start over, stop the server and delete the `data/` folder.

A clone of the repository updates with `git pull` and `npm install`, not with the update assistant. For a site you want to run, use the installer.

## What you have afterwards

```
my-site/
  .env                 settings, loaded on every start
  .elysium/manifest.json   list of program files (from a release package)
  admin/               admin interface
  server/              server, command line tools, launcher
  extensions/          bundled extensions and your own
  starters/            the website starters
  data/                database, uploads, backups
my-site-frontend/      your website, if you picked a starter
```

The installer writes this `.env`:

```bash
PORT=4000
HOST=127.0.0.1
ELYSIUM_PUBLIC_URL=http://localhost:4000
```

Further lines in it are commented out: the values for running behind a reverse proxy and the variables for the AI features. All settings are listed under [Environment variables](environment-variables.md). Already set environment variables win over `.env`.

`data/` holds everything that is yours: the database `elysium.sqlite`, uploaded files in `uploads/` and the daily backups in `backups/`. Keep it when you move or update Elysium CMS; see [Backups](backups.md).

## First sign-in

Open `http://localhost:4000/admin/` (or `http://localhost:5173/admin/` with `npm run dev`) and sign in with the email and password from setup.

The admin interface has built-in documentation for editors and developers under **Info → Documentation**, in all eight interface languages.

Locked out? `npm run cli -- reset-password` sets a new password from the terminal; see [CLI reference](cli.md).

Next: [Fetching content](fetching-content.md) to connect your website, or [Running in production](production.md) to put Elysium CMS on a server.
