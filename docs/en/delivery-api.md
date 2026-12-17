---
title: Delivery API reference
description: Every public endpoint of the Elysium CMS delivery API with parameters, responses, authentication, caching headers and error codes.
updated: 2026-12-11
---

## Overview

All paths are relative to the address of your CMS, for example `https://cms.example.com`. Endpoints answer with JSON unless the table says otherwise. They are meant for websites and build tools; whether they need a token is described under [Authentication](#authentication).

For an introduction with examples, read [Fetching content](fetching-content.md) first.

## Authentication

Send a token in the `Authorization` header:

```bash
curl -H "Authorization: Bearer mdt_…" https://cms.example.com/page/products
```

Create tokens under **Settings → API access**. The token is shown once; only a hash is stored. A token can have a validity period, after which it is rejected.

| Token type | What it reads |
|------------|---------------|
| Delivery | Published content |
| Preview | Published content, and drafts with `?preview=1` |

- Without a token, published content is available as long as **Publicly available** is on under **Settings → Delivery** (the default). When it is off, every request needs a token.
- A Preview token only works while the account that created it is active, may see pages and is not limited to page areas.
- A signed-in admin session with the permission to see pages also counts, so editors can open drafts in the browser. With page areas, drafts are only shown inside those areas.

## Common parameters

The tables below list which endpoint takes which of these.

| Parameter | Meaning |
|-----------|---------|
| `?preview=1` | Include drafts and the working state. Needs a Preview token or a signed-in session; otherwise `403 PREVIEW_FORBIDDEN`. `true` works as well |
| `?env=<name>` or header `X-Elysium-Env: <name>` | The environment of the calling website, as named under **Settings → Websites** (at most 40 characters, case does not matter). Pages and elements restricted to environments are only delivered to a matching caller |
| `?lang=<code>` | Language for endpoints without a path, for example `en` or `de-ch`. Unknown codes fall back to the default language. `/page/...` takes the language from the path instead |

Cross-origin requests may only send the headers `Authorization` and `Content-Type`, so browsers on another origin should use `?env=` instead of the header.

> **Note:** `?env=` and `X-Elysium-Env` select content, they do not protect it. Anyone who knows or guesses an environment name (such as `Staging`) can fetch the pages and elements limited to it. Keep confidential content as a draft, or turn off **Publicly available** under **Settings → General** so that every request needs a Delivery token. The addresses of your websites are not part of public responses.

## Pages

| Method and path | Parameters | Returns |
|-----------------|------------|---------|
| `GET /page` | `preview`, `env` | The home page in the default language |
| `GET /page/<path>` | `preview`, `env` | The page with this path, for example `/page/products` or `/page/en/products` |
| `GET /api/delivery/pages/:id` | `preview`, `env`, `lang` | The page with this id |
| `GET /api/delivery/navigation` | `preview`, `env`, `lang` | The navigation tree only |
| `GET /api/delivery/routes` | `preview`, `env` | Every deliverable path in every language, for static generation |

**Page responses** have the shape `{ site, page, navigation? }`:

- `site`: `name`, `languages` (`code`, `name`), `defaultLanguage`. The addresses of your websites (**Settings → Websites**) are not included: they would tell every visitor where your staging or development site runs.
- `site.frontends` is **deprecated** and always an empty array. It stays in the response and in the generated types so that existing frontends that read it keep working; it will be removed in a later version.
- `page`: `id`, `title`, `slug`, `path`, `lang`, `alternates` (`lang`, `path`), `kind` (`page` or `link`), `status`, `meta` (`seoTitle`, `seoDescription`, `noIndex`, `ogImage`, `navTitle`, and `url`, `newTab` for pages of the kind "link"), `publishedAt`, `updatedAt`, `breadcrumbs`, `children`, `elements`.
- `elements`: `id`, `type`, `data`, and `anchor` if set.
- `navigation`: only while **Include navigation** is on under **Settings → Delivery**.

Extensions can add fields to the page, for example the "reading-time" extension. The TypeScript type of the response is `ElysiumPageResponse` (see [Types and component scaffolds](types-and-scaffolds.md)).

**Paths** are matched case-insensitively, after decoding, without a trailing slash and without a trailing `.json`. Folders are never delivered as pages.

**Navigation entries** have `id`, `title` (the navigation title), `path`, `kind`, `children`, and `url` and `newTab` for pages of the kind "link". The subpages of the home page form the top level; the home page itself is not an entry. Pages hidden from the navigation and folders (with their contents) are left out.

**Routes** are a list of `{ id, lang, path, title, updatedAt }`, sorted by path. Only pages of the kind "page" are listed.

## Redirects

| Method and path | Parameters | Returns |
|-----------------|------------|---------|
| `GET /api/delivery/redirects` | `env` | All redirects as `[{ "from", "to", "status" }]`, for example for `next.config.js`. Redirects whose target page is not visible are left out |

When `GET /page/<path>` hits an address with a redirect instead of a page, it answers:

| Part | Value |
|------|-------|
| Status | `301` or `302`, as set on the redirect |
| Header `X-Elysium-Redirect` | The target; characters outside ASCII are percent-encoded |
| Header `Location` | Only for internal targets: `/page/<new path>`, so a client that follows redirects gets the new page's JSON |
| Body | `{ "redirect": { "from": "/old", "to": "/new", "status": 301 } }` with the target unchanged |

External targets never get a `Location` header. Read them from the body and send the browser there.

## Records

| Method and path | Parameters | Returns |
|-----------------|------------|---------|
| `GET /api/delivery/records/:type` | `limit` (1–200, default 50), `offset` (default 0), `preview`, `env`, `lang` | Published records of a type, newest first |
| `GET /api/delivery/records/:type/:id` | `preview`, `env`, `lang` | One record |

A list has the shape `{ type: { key, name }, total, limit, offset, items }`. Each record has `id`, `type`, `title`, `publishedAt`, `updatedAt` and `data`. With `?preview=1` the list includes drafts, sorted by creation date. Unknown types, element types and record types that an extension delivers only through pages answer `404`. Records are not translated; `lang` only affects the paths of page links inside them.

## Search

| Method and path | Parameters | Returns |
|-----------------|------------|---------|
| `GET /api/delivery/search` | `q` (at most 100 characters), `limit` (1–50, default 20), `lang`, `env`, `preview` | Pages and records that contain every term |

```json
{ "query": "workshop", "total": 1, "results": [
  { "kind": "page", "id": 6, "title": "Contact", "path": "/contact", "lang": "en", "snippet": "… our workshop service …", "score": 3 }
] }
```

Records appear as `{ "kind": "record", "id", "type", "title", "snippet", "score" }`. Results are sorted by score; hits in the title score higher. `total` is the number of results returned. An empty `q` returns no results. Each client may search 60 times per minute.

## TypeScript types

| Method and path | Returns |
|-----------------|---------|
| `GET /api/delivery/types.ts` | A TypeScript file (`text/plain`) with types for everything this API returns, generated from your content types |

It follows the same token rules as the content endpoints. See [Types and component scaffolds](types-and-scaffolds.md).

## Images

| Method and path | Returns |
|-----------------|---------|
| `GET /uploads/<file>` | The uploaded file, or an image variant when parameters are given |

| Parameter | Values |
|-----------|--------|
| `w`, `h` | Width and height in pixels. Rounded to steps of 10, at least 16, at most 2560, never larger than the original |
| `format` | `webp`, `avif`, `jpeg` (or `jpg`), `png` |
| `fit` | `cover` (default: crop around the focus point), `contain` or `inside` (fit the whole image into the box). Only with both `w` and `h` |
| `q` | Quality from 30 to 95 in steps of 5, default 80. Only for WebP, AVIF and JPEG |

- Variants exist for JPEG, PNG, WebP, AVIF and GIF. Other files (PDF, video) are sent as they are; videos support range requests.
- Files under `/uploads` need no token, even when delivery is token-only.
- Originals are cached with `public, max-age=31536000, immutable`, variants with `public, max-age=86400`.
- At most 60 variants are kept per image. Creating new variants is limited per client (`429`); already created variants are not limited. When too many conversions are waiting, the answer is `503 BUSY`.

The image object in the JSON has `id`, `url` (absolute), `alt`, `mime`, `width`, `height`, `focus` (`x`, `y` between 0 and 1) and `name`.

## Sitemap and robots.txt

| Method and path | Parameters | Returns |
|-----------------|------------|---------|
| `GET /sitemap.xml` | `frontend` | XML sitemap |
| `GET /api/delivery/sitemap.xml` | `frontend` | The same |
| `GET /robots.txt` | `frontend` | The robots.txt from **Settings → Sitemap & robots.txt**, with `{sitemap}` replaced by the sitemap address |
| `GET /api/delivery/robots.txt` | `frontend` | The same |

- `frontend` names a website from **Settings → Websites** (case does not matter). Without it, the website named "Live" is used, otherwise the first one. Without any website, the CMS's own address.
- Other websites than that default one (for example `Staging`) are only used with a Delivery or Preview token (`Authorization: Bearer …`) or for a signed-in user; otherwise the default website is used, so that nobody learns the address of your staging site from these files. Websites on your own computer (`localhost`) can always be chosen. Responses for another website chosen with a token are never cached publicly.
- The sitemap only lists pages that exist for that website, with `lastmod`, without pages marked `noIndex`, and with `hreflang` links when there is more than one language. It follows the token rules; robots.txt is always public.
- robots.txt is cached for an hour (`public, max-age=3600`). When the address has to come from the request because no website and no `ELYSIUM_PUBLIC_URL` is set, neither file may be cached (`no-store`).

## Live updates

| Method and path | Returns |
|-----------------|---------|
| `GET /api/delivery/events` | A stream of server-sent events |

```text
event: change
data: {"event":"publish","pageId":6,"path":"/contact"}
```

- `event` is one of `publish`, `unpublish`, `update`, `move` and `delete`. Changes to drafts are not reported.
- `pageId` and `path` are `null` when visitors cannot see the page (for example, it is scheduled for later or sits below a draft).
- The stream exists only while delivery is public; otherwise it answers `403 FORBIDDEN`. It needs no token.
- Each client (IPv4 address or IPv6 /64 network) may keep 8 connections, an IPv6 /48 network 32, the server 500 in total. Beyond that the answer is `429` with `Retry-After: 30`.
- The server sends a keep-alive comment every 25 seconds and asks clients to reconnect after 5 seconds.

## Visitor statistics

| Method and path | Body | Returns |
|-----------------|------|---------|
| `POST /api/delivery/visit` | JSON, also sent as text (for `navigator.sendBeacon`), at most 2048 bytes | Always `204`, whether the visit was counted or not |

| Field | Meaning |
|-------|---------|
| `p` | Path of the page view (1–600 characters) |
| `r` | Referrer host or URL (at most 300 characters) |
| `w` | Window width in pixels (0–20000) |
| `c` | Campaign name (at most 200 characters, without `<` or `>`) |
| `e` | Name of an event (1–200 characters, without `<` or `>`); a body with `e` counts as an event, not a page view |

It needs no token and no CORS approval. Each client may send 120 reports per minute.

## Scripts for websites

The CMS serves three small scripts. Load them from the CMS address.

| Path | Purpose | Interface |
|------|---------|-----------|
| `/bridge.js` | Connects the website to **Visual editing**. Does nothing outside the editor | `elysium.onUpdate(callback)`, `data-elysium-element`, `data-elysium-field`, `data-elysium-link`, optional `data-admin-origin` on the script tag. See [Visual editing](visual-editing.md) |
| `/live.js` | Reports published changes to the open page | `elysiumLive.onChange(callback)`; the callback gets `{ event, pageId, path }` |
| `/visits.js` | Counts page views without cookies, plus downloads and clicks on external links | `elysiumVisits.event('Name')`, or `data-elysium-event="Name"` on an element. Silent inside the admin's preview |

The scripts are sent with `Cache-Control: no-cache`. A small demo website that uses this API runs under `/demo/`.

Extensions add their own routes under `/api/ext/<extension>/…`; the form submission of the "Forms" extension is one of them (see [Forms](forms.md)).

## Caching

Content responses carry these headers:

| Situation | `Cache-Control` |
|-----------|-----------------|
| Token, signed-in session, `?preview=1`, or delivery not public | `private, no-store` |
| Public, **Caching in CDNs** set and `ELYSIUM_PUBLIC_URL` set | `public, max-age=0, s-maxage=<seconds>, stale-while-revalidate=<seconds>` |
| Public otherwise | `public, max-age=0, must-revalidate` |

All of them send `Vary: Authorization, Cookie, X-Elysium-Env`. Public `200` responses of `/page`, `/page/...` and `/api/delivery/...` carry an `ETag`; a request with a matching `If-None-Match` gets `304 Not Modified` with an empty body.

Media URLs in the JSON are absolute. They are built from `ELYSIUM_PUBLIC_URL`, or from the request's host when it is not set (see [Environment variables](environment-variables.md)).

## CORS

Every origin may read the delivery API, `/uploads` and the scripts, unless you list allowed origins under **Settings → Delivery → Allowed origins (CORS)**. Allowed methods are `GET`, `HEAD` and `OPTIONS`, plus `POST` for `/api/delivery/visit` and extension routes under `/api/ext/`. Allowed request headers are `Authorization` and `Content-Type`. Credentials are not allowed. The admin API never answers other origins.

## Status codes and errors

Errors have this shape (the messages are in German):

```json
{ "error": "TOKEN_REQUIRED", "message": "Für die Delivery-API wird ein API-Token benötigt." }
```

Some errors add `details`; an unknown page on `/page/...` adds the normalized `path`.

| Status | `error` | When |
|--------|---------|------|
| `200` | – | Success |
| `204` | – | `POST /api/delivery/visit` |
| `301`, `302` | – | `/page/...` hit a redirect (see [Redirects](#redirects)) |
| `304` | – | The `ETag` in `If-None-Match` is current |
| `401` | `INVALID_TOKEN` | Unknown or expired token, or a Preview token whose account may no longer see drafts |
| `401` | `TOKEN_REQUIRED` | Delivery is not public and the request has no token |
| `403` | `PREVIEW_FORBIDDEN` | `?preview=1` without a Preview token or session, or a page outside the signed-in user's page areas |
| `403` | `FORBIDDEN` | Live updates while delivery is not public |
| `404` | `NOT_FOUND` | No page, record, record type or file |
| `422` | `INVALID_FIELDS` | A parameter is out of range, for example `limit=500`; `details.fields` names it |
| `429` | – | Too many requests: search, statistics, new image variants, live update connections. Image variants and live updates answer with `RATE_LIMITED` |
| `503` | `NOT_INSTALLED` | Elysium CMS is not installed yet |
| `503` | `UPDATING` | An update is running. Reading works; `POST` requests are rejected with `Retry-After: 30` |
| `503` | `BUSY` | Too many image conversions at once |
