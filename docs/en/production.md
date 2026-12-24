---
title: Running in production
description: Run Elysium CMS on a server with npm start, systemd or Docker, behind a reverse proxy with HTTPS.
updated: 2026-12-24
---

## Where it can run

Elysium CMS and your website are two separate things, and they have different needs.

- **Your website** (Nuxt, Next.js, Astro, …) can live anywhere, including Vercel, Netlify or Cloudflare Pages. It only fetches JSON from Elysium CMS.
- **Elysium CMS itself** needs a process that keeps running and a disk that keeps its files: the SQLite database (unless you use [MySQL or MariaDB](database.md)) and the uploads. That rules out serverless platforms such as Vercel or Netlify Functions, but leaves plenty:
  - a small VPS (for example Hetzner or DigitalOcean) or your own server, with the [installer](installation.md#installer) or Docker,
  - a NAS (Synology, Unraid, QNAP) or a home server, with Docker,
  - platforms that run containers with a persistent volume: Railway, Fly.io, Render (with a disk), Coolify, Dokku.

## Start it with npm start

```bash
HOST=127.0.0.1 PORT=4000 npm start
```

In a clone of the repository, install and build the admin interface first:

```bash
npm install
npm run build        # builds the admin interface into admin/dist
```

An installation from the installer already comes with the admin interface built.

One process serves everything:

| Path | What |
| --- | --- |
| `/admin/` | Admin interface |
| `/page/…` | Published pages as JSON |
| `/api/` | Delivery API and admin API |
| `/uploads/` | Uploaded files |

Settings can live in a `.env` file in the project folder; it is loaded on start. Variables already set in the environment win. All of them are listed under [Environment variables](environment-variables.md).

### The launcher

`npm start` runs Elysium CMS under a small launcher (`server/launcher.mjs`, no dependencies). The launcher:

- starts the server in production mode,
- passes Ctrl+C and stop signals on to it,
- restarts it when asked,
- carries out updates: it swaps the program files after the server has stopped, checks that the new version comes up and switches back to the previous version (files and database) if it does not.

When an update brings a new version of the launcher itself, the running launcher hands over to the new one the next time the server restarts (for example at the next update): it starts the new launcher as its own child process, passes stop signals on and ends with it. The process ID your service manager sees stays the same, so nothing needs restarting by hand. When Elysium CMS is stopped, both end together.

The old launcher stays in memory as a waiting parent process – a small idle Node process. Each further update that brings a new launcher adds one more. That does no harm; a full restart of the service (for example `systemctl restart elysium`) cleans this up.

**After the update from 0.8:** launchers before 0.9 cannot hand over yet. The 0.8 launcher keeps running after the update to 0.9 and would also carry out the next update itself, without the newer checks. One-click updates keep working, but restart the service once when it suits you (for example `systemctl restart elysium` or `pm2 restart elysium`). Until then, **Settings → Update** shows a note, and the server log has a warning at each start.

One-click updates in the admin need the launcher. So start Elysium CMS with `npm start`, also in a service manager. See [Updating](updating.md).

### systemd

```ini
# /etc/systemd/system/elysium.service
[Unit]
Description=Elysium CMS
After=network.target

[Service]
WorkingDirectory=/srv/elysium
ExecStart=/usr/bin/npm start
Restart=on-failure
User=elysium

[Install]
WantedBy=multi-user.target
```

The user (`elysium` here) must be allowed to write to the project folder, or one-click updates are not possible.

With pm2:

```bash
pm2 start npm --name elysium -- start
```

## Behind a reverse proxy

Put Elysium CMS behind a reverse proxy with HTTPS, such as Caddy, nginx or Traefik. Then set three things in `.env`:

```bash
HOST=127.0.0.1
ELYSIUM_PUBLIC_URL=https://cms.example.com
ELYSIUM_TRUST_PROXY=loopback
```

- `HOST=127.0.0.1` is the default. It keeps the port reachable only from the same machine, so all traffic goes through the proxy. Use `HOST=0.0.0.0` only if the proxy runs on another machine.
- `ELYSIUM_PUBLIC_URL` is the address people use. Media URLs, links in emails and the setup link in the log are built from it. Without it, the server logs a warning on start and derives media URLs from the request.
- `ELYSIUM_TRUST_PROXY` makes Elysium CMS believe the `X-Forwarded-*` headers of the proxy. Only then are cookies marked secure and client IPs detected correctly. `loopback` trusts only a proxy on the same machine. If the proxy runs elsewhere, use its address; with Docker, see [below](#docker-in-production).

| `ELYSIUM_TRUST_PROXY` | Trusts `X-Forwarded-*` from |
| --- | --- |
| `false` (default) | Nobody |
| `true` | Proxies on the same machine or in a private network (loopback, 10.x, 172.16–31.x, 192.168.x and their IPv6 counterparts) |
| `loopback` | Only a proxy on the same machine |
| `203.0.113.10` | Exactly this address; several addresses or networks separated by commas |

Elysium CMS never trusts everybody. Clients from the internet cannot fake their IP or the host name this way.

**Without `ELYSIUM_TRUST_PROXY`, every visitor looks like the proxy.** Then every limit per visitor applies to all of them together: five wrong passwords for an account, typed by anyone, lock that account for everybody for 15 minutes – the admin's account included, and the limits for "Forgot password?", live preview connections and form submissions are shared by the whole site. When requests with `X-Forwarded-For` or `Forwarded` arrive from the same machine or a private network while `ELYSIUM_TRUST_PROXY` is not set, Elysium CMS writes a warning to the log once and shows a notice on the dashboard to everyone who may manage settings. The notice goes away after a restart with the variable set.

Two more things belong to it. Otherwise someone can fake the client IP, and with it get around the brake on sign-in attempts and the limits per address, or lock an account with made-up failed attempts.

**The proxy must set `X-Forwarded-For` itself.** Caddy and Traefik do that on their own. A bare `proxy_pass` in nginx passes the visitor's header on unchanged; add the headers:

```nginx
location / {
    proxy_pass http://127.0.0.1:4000;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
}
```

**The port must be reachable only through the proxy.** Whoever reaches it directly from an address Elysium CMS trusts can claim any client IP. Keep `HOST=127.0.0.1`, or with Docker publish the port as `127.0.0.1:4000:4000`. If other machines in the same private network can reach the port (intranet, VPN, container network), set `ELYSIUM_TRUST_PROXY` to the proxy's address or `loopback` instead of `true`.

> **Note:** nginx accepts request bodies up to 1 MB by default. Elysium CMS takes uploads up to 25 MB and import files up to 512 MB, so raise `client_max_body_size` accordingly.

## Docker in production

The `docker-compose.yml` from the [installation](installation.md#docker) has the production settings as comments. Behind a proxy on the same machine:

```yaml
services:
  elysium:
    image: ghcr.io/schneewittchelchen/elysium-cms:latest
    restart: unless-stopped
    init: true
    ports:
      - "127.0.0.1:4000:4000"
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    environment:
      ELYSIUM_PUBLIC_URL: https://cms.example.com
      ELYSIUM_TRUST_PROXY: "true"
    volumes:
      - elysium-data:/data

volumes:
  elysium-data:
```

- The image runs Elysium CMS as an unprivileged user and keeps the database, uploads and backups in `/data`. The program files belong to another user, so the server cannot change them; only `/data` is writable. This is also why the admin cannot create extension skeletons in the container: build your own extensions into your own image.
- Inside the container, the proxy connects from the Docker network, not from `127.0.0.1`. That is why `ELYSIUM_TRUST_PROXY` is `"true"` here (proxies in a private network) and not `loopback`. Publishing the port only on `127.0.0.1` keeps everybody else out.
- Inside the container there is no one-click update, because the program files belong to the image. The admin still tells you when a new version is out. Update with `docker compose pull && docker compose up -d`; see [Updating](updating.md#docker).
- Email and AI settings can go into `environment` as well; see [Email](email.md#configure-with-environment-variables) and [Environment variables](environment-variables.md).

## The data folder

Everything that belongs to your site is in one folder: `data/` in the project, `/data` in Docker, or wherever `ELYSIUM_DATA_DIR` points.

| Path | Content |
| --- | --- |
| `elysium.sqlite` | The database (with `-wal` and `-shm` files while it runs) |
| `uploads/` | Uploaded files |
| `backups/` | The automatic and manual backups |
| `updates/` | Downloads, the previous version and results of updates |

The database files are readable only by the user Elysium CMS runs as. Elysium CMS backs itself up daily into `backups/`, but on the same disk. Copy the folder to another machine regularly; see [Backups](backups.md).

## Health check and monitoring

`GET /api/meta` answers with status 200 and a small JSON object as soon as the server is up – without sign-in. It contains, among other things, the running `version`. The Docker image uses it as its health check, and the launcher uses it after an update. Point your uptime monitor at it:

```bash
curl -f https://cms.example.com/api/meta
```

The server writes its log to standard output (in systemd: `journalctl -u elysium`). `LOG_LEVEL` sets the detail, for example `debug` or `warn`. Sign-ins, lockouts and changes to pages, users, roles, tokens and extensions are also recorded in the admin under **Activity**.

## Before you go live

- Set `ELYSIUM_PUBLIC_URL` to the HTTPS address of the CMS.
- Set `ELYSIUM_TRUST_PROXY` and keep the port reachable only through the proxy.
- Set up [email](email.md), so people can reset their password and you can invite users.
- Copy the backups to another machine; see [Backups](backups.md).
- Read [Security](security.md) for what Elysium CMS does on its own and what is up to you.
