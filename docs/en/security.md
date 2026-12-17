---
title: Security
description: What Elysium CMS protects on its own – sign-in, permissions, uploads, requests – what you should set up yourself, and how to report a vulnerability.
updated: 2026-12-17
---

Elysium CMS comes with a set of protections that need no configuration. A few things depend on how you run it; they are listed under [What you should do yourself](#what-you-should-do-yourself).

## Sign-in and accounts

- **Passwords** are hashed with scrypt and need at least 10 characters. Unknown email addresses, wrong passwords and locked accounts get the same answer in the same time, so nobody can find out which accounts exist. Changing your email address or password needs your current password.
- **Sign-in throttling:** failed attempts first slow down only the sender, and an account is locked only by distributed guessing. Sign-in is also rate-limited, like all limited routes per IPv4 address or IPv6 /64 network. The counters are atomic, also with parallel requests.
  - Five wrong passwords pause only the sender (IP address or IPv6 /64 network) for 15 minutes. The account itself cannot be locked out this way.
  - Because an IPv6 connection usually has many /64 networks, 20 failed attempts from the same /48 network pause the whole /48 – again only for this sender.
  - Only 50 failed attempts within 15 minutes from at least 10 different networks (IPv4 addresses or IPv6 /48 networks) lock the account for everyone. If the 50 come from fewer networks, only those networks pause for 15 minutes.
  - Once someone signs in correctly from a network, that network's typos no longer count, and it is not paused along with the others.
  - Limit of this approach: if many customers of one provider share a /48 network, someone in it can pause the password sign-in of an account for everyone else in the same /48 for 15 minutes. Signing in with a passkey still works, as does signing in from any other connection, and an administrator can lift the pause in the user list (**Unlock**).
- **Sessions** are a random token in an `httpOnly`, `SameSite=Strict` cookie. Over HTTPS the cookie has the `__Host-` prefix, so no neighbouring subdomain can plant a cookie. The database stores only the SHA-256 hash of the token. A session expires after 12 hours of inactivity, and after 7 days at the latest.
- **Changing a password** ends all other sessions and revokes the account's agent and preview tokens. The same happens when a password is set anew, the login protection is reset, the authenticator app is turned on or a passkey is removed. Creating a token needs the current password.
- **Unsaved work survives an expired sign-in:** if the sign-in expires while an editor has unsaved changes, the page stays as it is. A dialog offers to sign in again in a new tab and then save (or discard). Closing or reloading a tab with unsaved changes makes the browser ask first.
- **Links from emails** (forgot password, invitations) contain 32 random bytes and are stored only as a SHA-256 hash. They are valid for 1 hour or 7 days, work once, and only the newest one per person and kind counts. The address in the link never comes from the request's host header. "Forgot password?" reveals neither by its answer nor by its response time whether an account exists. The email alone does not open a protected account: after a reset, sign-in still asks for the authenticator app code, and accounts with a passkey confirm the reset with one of them. See [Email](email.md).
- **Login protection** (optional, per account): a second factor with an authenticator app (TOTP) and passkeys (WebAuthn).
  - Each TOTP code works once, wrong codes count like wrong passwords, and recovery codes are stored only as hashes.
  - Passkeys always require the person to verify themselves on the device and are bound to the address of the backend, so a copied sign-in page at another address gets no valid answer.
  - Setting up and removing either needs the current password.
  - The authenticator app's secret is stored in the database, and therefore in backups. The database file is readable only by the service.
- **Setup wizard:** works only with the token from the server console, and only once.

## Permissions and page areas

- **Permissions** are checked on the server on every request, with protection against privilege escalation; see [Roles and permissions](roles-and-permissions.md). Only people who may publish decide what becomes public – this includes turning published pages into folders, moving them into other areas and changing the address of a folder (it is part of the address of every page below it). Preview tokens, which show drafts, require permission to read pages.
- **Page areas apply everywhere.** People limited to parts of the page tree cannot change the home page, see only published pages outside their area in the preview search, and can change a role only if they could edit every person with that role directly. The limit cannot be shed: changing or deleting roles and managing accounts works only as long as nobody – yourself included – ends up with a larger area than your own. Titles of pages outside the area appear neither in the quality check nor in the visitor statistics while the page is not public. The page tree is at most 60 levels deep.
- **Preview tokens** work only as long as the account that created them could see all drafts itself: active, with the permission **View pages** and without a limit to page areas. Otherwise its tokens no longer show drafts; create a new one.
- **AI agents (MCP)** need an agent token. An agent has exactly the permissions of the account behind the token, and every check runs through the same routes as in the admin interface. Web pages from other addresses are rejected. See [MCP](mcp.md).
- **Extensions:** changing an extension's settings and starting its tasks by hand needs, besides **Manage extensions**, the permissions the extension itself defines. Responses of extension routes are not cached unless the extension sets that itself.
- **Redirects:** people limited to page areas see and create only redirects to pages in their area.
- **Export and import** affect all content and therefore need all the permissions involved and an unrestricted page area.
- **Live means live:** only people who may publish can turn a published page into a link (or back) and change the target of a published link. A published page always has a frozen version, so its working copy is never public by accident.

## Requests and responses

- **CSRF protection:** admin requests that change something need the header `X-Requested-With: elysium`, which other websites cannot set without a CORS permission.
- **Admin API only for signed-in users:** requests without a session are rejected before their body is even read.
- **HTTP headers** through Helmet (Content Security Policy, `frame-ancestors 'none'` and more), plus a `Permissions-Policy` that turns off camera, microphone, location, payment and USB on the APIs and the delivery. The admin pages leave it out, because the visual editor shows your frontend inside them and the header would switch these features off there too. Error responses for malformed addresses carry the same headers. CORS applies only to the delivery API, never to the admin API.
- **Caching:** responses that use a token or session are sent as `private, no-store` with `Vary: Authorization, Cookie`, so nothing protected ends up in a CDN.
- **Slow requests:** requests whose body does not arrive completely within five minutes are ended.
- **Outgoing requests** (webhooks, notifications from extensions through `ctx.post`) cannot reach internal addresses in production. The check applies to the address the connection is actually made to, including IPv6 notations with an embedded IPv4 address, and redirects are not followed. Extensions should use `ctx.post` instead of `fetch` for addresses that can be set in the admin.

## Uploads and media

- **Uploads:** the file type is detected from the bytes, not the file extension. Allowed are JPG, PNG, GIF, WebP, AVIF, PDF and MP4. SVG is blocked on purpose. Files get random names and a `nosniff` header. Images over 50 megapixels are rejected (decompression bombs).
- **Image sizes** are limited: 60 variants or 48 MB per image, 2 GB for all together. What nobody has requested for the longest time goes first. Per image, the variants of the connection (IP address or IPv6 /64 network) that created most of them go first: whoever floods with nonsense sizes pushes out their own, not the sizes your website uses. Variants are also limited in rate and in how many are made at once.
- **Photos are stored without location.** On upload, Elysium CMS removes GPS and location data (EXIF and XMP) from JPG, PNG, WebP and AVIF without re-encoding the image; animations, orientation and other data (camera, author) stay. GIF and MP4 are not cleaned – videos from phones can contain a recording location. Images uploaded before version 0.6.1 (except JPEG EXIF) can still contain a location: `npm run cli -- strip-locations` cleans them afterwards (browsers and CDNs may deliver the old version for a while, and older backups keep the old files), or upload the images again. Crafted or very unusually built images that cannot be checked in reasonable time are rejected.
- **Portrait photos:** width and height are those of the displayed image (EXIF orientation or rotation in AVIF), and crops follow the focal point. Dimensions stored up to version 0.6.0 are corrected once on the first start.
- **Files are public through their address.** Whatever is under `/uploads/…` can be fetched by anyone who knows the address – even if the file is used only on an unpublished page, or delivery is switched to tokens. Files are protected only by their random, unguessable name. Do not put anything truly confidential into the media.
- **Embedding:** any website may embed uploaded files (for example a PDF under `/uploads/…`) in `iframe`, `embed` or `object`. The backend itself can never be embedded (`frame-ancestors 'none'`).

## Content and data

- **Input** is validated with Zod or against the field definitions; unknown fields are dropped. Rich text is rebuilt against an allow-list, and `javascript:` links are removed.
- **Imports** are checked and cleaned like user input – nothing reaches the database unchecked. **Replace everything** makes a backup first.
- **Delivery checks the field type:** if the type of a field changes, frontends never get a value of the old type (for example a raw string where rich text is expected). References between records are resolved only to a limited extent per response.
- **Translated addresses** are unique per language, checked the way visitors get them: a draft of a translation cannot hide that a page takes the address of another one.
- **IDs are never reused,** not even after deleting. Old references – in published versions, to images, in page areas of roles – can never point to someone else's newer object.
- **File permissions:** the database (with its `-wal` and `-shm` files) is readable only by the user Elysium CMS runs as (0600).
- **Secret extension settings** (for example a webhook secret, the webhook URL or the forms notification address) never leave the server in plain text; "secret" exists only for top-level fields. An extension's settings are shown and saved only by people who also hold the permissions the extension registers itself. With `secretFor: ['via', 'baseUrl']`, a secret belongs to other settings: if one of them changes, the secret is not reused but asked for again. In your own routes, `pageAllowed(req, pageId)` filters by the user's page areas.
- **Live preview:** the preview frame runs in a sandbox and cannot redirect the admin window; links to other addresses are not opened in the editor. Important: the configured frontend is trusted for the preview. Scripts there see the drafts of the open page and can change texts (not publish). So only add frontends you control. The bridge in the frontend accepts content only from the editor of the backend `bridge.js` was loaded from, and sends input only there. If another website embeds your frontend, the bridge stays passive. If the editor runs at a different address than the script, set it explicitly: `<script src="/bridge.js" data-admin-origin="https://cms.example.com">`. See [Visual editing](visual-editing.md).
- **Activity log** for sign-ins, lockouts and changes to pages, users, roles, tokens and extensions, under **Activity**.

## What you should do yourself

- **Use HTTPS.** Put Elysium CMS behind a reverse proxy with HTTPS and set `ELYSIUM_PUBLIC_URL` to the HTTPS address. Only then do cookies get the `Secure` flag and the `__Host-` prefix. See [Running in production](production.md#behind-a-reverse-proxy).
- **Set `ELYSIUM_TRUST_PROXY` – and nothing more.** Behind a proxy, set it so client IPs are detected correctly; otherwise every visitor seems to come from the proxy. Make sure the proxy sets `X-Forwarded-For` itself and that the port is reachable only through the proxy. Otherwise someone can claim any client IP, get around the sign-in throttling or lock an account with made-up failed attempts.
- **Handle tokens like passwords.** Tokens under **Settings → API access** give lasting access: a delivery token reads content, a preview token shows drafts, an agent token acts with your permissions. Create one per purpose, prefer "Agent · read only" where an agent only needs to read, and delete tokens you no longer use. Changing your password revokes your agent and preview tokens.
- **Turn on login protection** – an authenticator app or a passkey – at least for administrators.
- **Only add frontends you control** under **Settings → General**, section **Websites**; scripts there can see the drafts of the page open in the editor.
- **Only install extensions you trust.** Extensions run with full rights on the server. Leave `ELYSIUM_ALLOW_SCAFFOLD` off in production and `ELYSIUM_WEBHOOKS_ALLOW_PRIVATE` off unless you need webhooks into your internal network.
- **Protect the database and the backups like a password safe.** They contain password hashes and authenticator secrets, and in plain text everything you entered in the admin: the password of your mail server or the key of your sending service, AI keys, webhook secrets and the secret settings of extensions. Whoever gets a copy of `elysium.sqlite` or a backup can use them. Copy backups to another machine, but not to a place others can read. Keys you set as environment variables (for example `ELYSIUM_SMTP_PASSWORD` or `ANTHROPIC_API_KEY`) are not in the database; use them if you want to keep secrets out of backups. If a backup ever gets into the wrong hands, change those passwords and keys.
- **Stay up to date.** Security fixes go into the latest release only; see [Updating](updating.md).

## Report a vulnerability

Please **do not open a public issue** for security problems.

Report them privately through GitHub: on the [repository page](https://github.com/Schneewittchelchen/elysium-cms), open the **Security** tab and choose **Report a vulnerability**. Describe what you found, how to reproduce it and which version or commit you tested. You get an answer as soon as possible. Once a fix is available, the issue is disclosed together with the fix.

Elysium CMS is in beta, and security fixes go into the latest release only – please always run the latest version.

**In scope:** authentication, permissions, page areas, the delivery and admin APIs, uploads, the installer.

**Out of scope:** Elysium CMS runs extensions with full rights on the server, and the preview trusts the frontends you configure. Problems that require installing a malicious extension or configuring a malicious frontend are out of scope.
