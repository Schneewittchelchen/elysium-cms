---
title: Fetching content
description: Load pages, navigation, records, images and search results from the Elysium CMS delivery API as JSON.
updated: 2026-12-11
---

## Load a page by its path

Every published page is available under `/page` plus its path:

```bash
curl https://cms.example.com/page                  # the home page
curl https://cms.example.com/page/products         # the page "Products"
curl https://cms.example.com/page/products/alpha   # a subpage
```

The path comes from the page tree. The home page has the path `/`, its subpages sit directly below it. Upper and lower case and a trailing slash do not matter: `/page/Products/` returns the same page as `/page/products`.

One request returns the page, its elements and the navigation:

```json
{
  "site": {
    "name": "My website",
    "languages": [{ "code": "en", "name": "English" }],
    "defaultLanguage": "en"
  },
  "page": {
    "id": 2,
    "title": "Products",
    "slug": "products",
    "path": "/products",
    "lang": "en",
    "alternates": [{ "lang": "en", "path": "/products" }],
    "kind": "page",
    "status": "published",
    "meta": { "seoTitle": "Products", "seoDescription": "", "noIndex": false, "ogImage": null, "navTitle": "Products" },
    "publishedAt": "2026-12-01T09:12:00.000Z",
    "updatedAt": "2026-12-01T09:12:00.000Z",
    "breadcrumbs": [{ "id": 1, "title": "Home", "path": "/" }],
    "children": [{ "id": 3, "title": "Product Alpha", "path": "/products/alpha" }],
    "elements": [
      {
        "id": 42,
        "type": "hero",
        "data": {
          "headline": "Our products",
          "subline": null,
          "image": { "id": 7, "url": "https://cms.example.com/uploads/a1b2c3d4e5.jpg", "alt": "Workshop", "mime": "image/jpeg", "width": 2400, "height": 1600, "focus": { "x": 0.5, "y": 0.4 }, "name": "workshop.jpg" },
          "ctaLabel": "Contact us",
          "ctaLink": { "type": "page", "pageId": 6, "path": "/contact", "title": "Contact", "newTab": false }
        }
      }
    ]
  },
  "navigation": [
    { "id": 2, "title": "Products", "path": "/products", "kind": "page", "children": [] },
    { "id": 6, "title": "Contact", "path": "/contact", "kind": "page", "children": [] }
  ]
}
```

Use `page.path` for routing on your website: it is the path without `/page`.

## What the response contains

| Key | Content |
|-----|---------|
| `site` | Name of the site, the websites from **Settings → Websites**, the languages and the default language |
| `page.meta` | SEO title, description, `noIndex`, Open Graph image and navigation title. Pages of the kind "link" also have `url` and `newTab` |
| `page.breadcrumbs` | The pages above this one, from the home page down |
| `page.children` | The visible subpages |
| `page.elements` | The content elements in order. Each has `id`, `type` (the key of its content type), `data` (its field values) and `anchor` if one is set |
| `page.lang`, `page.alternates` | The language of this version and the paths of all language versions (see [Multilingual sites](multilingual.md)) |
| `navigation` | The navigation tree. Only included while **Include navigation** is on in **Settings → Delivery** (the default) |

Your website maps every `type` to a component and passes it `data`. [Types and component scaffolds](types-and-scaffolds.md) generates TypeScript types for exactly this shape.

## What the server resolves for you

- **Images and files** come as an object with an absolute URL, alt text, size, MIME type and focus point.
- **Links to pages** come with the page's current path and title. Move a page in the tree and every link follows. A link to a page that is not visible comes as `null`.
- **Rich text** comes as structured JSON (the ProseMirror/TipTap format), never as HTML. Your website decides how to render it, so no HTML or script can be smuggled in.
- **References to records** come resolved, with only published records.
- **Nested elements** (for example in columns) come as `{ id, type, data }`, entries of a list field carry a `_uid`.
- **Empty or mismatched values** come as `null`. A rich text field never returns a plain string.
- **Hidden elements, drafts** and elements outside their scheduled period are left out.

## Pages that do not exist, and redirects

An unknown path answers with `404`:

```json
{ "error": "NOT_FOUND", "message": "Seite nicht gefunden.", "path": "/old-page" }
```

When a page is moved or renamed, Elysium CMS creates a redirect from the old address. For an address with a redirect, `/page/...` answers with the redirect's status (`301` or `302`), the header `X-Elysium-Redirect` and this JSON:

```json
{ "redirect": { "from": "/old-page", "to": "/new-page", "status": 301 } }
```

- **Internal target:** the response also has `Location: /page/new-page`. A client that follows redirects lands directly on the JSON of the new page.
- **External target:** there is no `Location` header. Read the target from the JSON and send the browser there. This way your server never fetches a foreign address and renders it as a page.

`GET /api/delivery/redirects` lists all redirects at once, for example for `next.config.js` or a Netlify `_redirects` file.

## Drafts and preview

Drafts are only visible with `?preview=1` and a Preview token:

```bash
curl -H "Authorization: Bearer mdt_…" "https://cms.example.com/page/contact?preview=1"
```

Create tokens under **Settings → API access**. A Delivery token reads published content; a Preview token also shows drafts. The token is shown once, when you create it. A Preview token stops working when the account that created it is deactivated, deleted or may no longer see drafts; changing that account's password also revokes it.

Signed-in editors can open the draft JSON of a page in the browser: **JSON** in the page editor opens it.

**Visual editing** does not need a Preview token: the admin sends the working copy to your website through the bridge (see [Visual editing](visual-editing.md)).

## Public or token only

By default, published pages are public. Switch off **Publicly available** under **Settings → Delivery**, and every request needs a token:

```bash
curl -H "Authorization: Bearer mdt_…" https://cms.example.com/page/products
```

Responses that depend on a token, a sign-in or `?preview=1` are sent with `Cache-Control: private, no-store`.

## CORS

Browsers on other origins may read the delivery API. Under **Settings → Delivery → Allowed origins (CORS)** you can limit that to a list of addresses; empty means every origin may read. **Take from websites** fills in the addresses from **Settings → Websites**. The admin API never allows other origins.

Cross-origin requests may send the headers `Authorization` and `Content-Type`. To name an environment from the browser, use `?env=` rather than the `X-Elysium-Env` header.

## Records

Records (news, products, team members) have their own endpoints. Lists are sorted newest first:

```bash
curl "https://cms.example.com/api/delivery/records/news?limit=10&offset=0"
curl https://cms.example.com/api/delivery/records/news/12
```

```json
{
  "type": { "key": "news", "name": "News" },
  "total": 24, "limit": 10, "offset": 0,
  "items": [{ "id": 12, "type": "news", "title": "New opening hours", "publishedAt": "2026-12-02T08:00:00.000Z", "updatedAt": "2026-12-02T08:00:00.000Z", "data": { "…": "…" } }]
}
```

Only published records are delivered. Records are not translated.

## Images in the size you need

Append parameters to any image URL:

```text
/uploads/a1b2c3d4e5.jpg?w=800                     width 800
/uploads/a1b2c3d4e5.jpg?w=800&h=450&format=webp   cropped to 16:9 as WebP
/uploads/a1b2c3d4e5.jpg?w=400&format=avif&q=70    AVIF at quality 70
```

Crops are made around the focus point editors set in the media library (`focus: { x, y }` in the JSON). Sizes are rounded to steps of 10 pixels, capped at 2560 and never larger than the original. Elysium CMS keeps the variants it has made; creating new ones is throttled per client, so a website that asks for the same sizes is never slowed down. All parameters are in the [Delivery API reference](delivery-api.md#images).

## Search

```bash
curl "https://cms.example.com/api/delivery/search?q=workshop+loan+car&lang=en"
```

```json
{ "query": "workshop loan car", "total": 1, "results": [
  { "kind": "page", "id": 6, "title": "Contact", "path": "/contact", "lang": "en", "snippet": "… our workshop service: fast, fair, with a loan car …", "score": 3 }
] }
```

The search reads titles and texts of all pages and records that are currently delivered, in the requested language and environment. Every term must occur, case does not matter, and hits in the title rank first. Records come as `{ "kind": "record", "type": "news", "id": 12, … }`. There is no separate index, so results are always current.

## Caching

Public responses carry an `ETag`. A browser, CDN or build tool that already has the current version gets `304 Not Modified` on its next request (`If-None-Match`) instead of the whole JSON. Browsers do this on their own.

With a CDN or proxy in front of Elysium CMS, choose a duration under **Settings → Delivery → Caching in CDNs** (1 minute to 1 hour). CDNs then answer from their cache for that long and refresh in the background (`s-maxage` and `stale-while-revalidate`), so changes reach them later. This only takes effect when `ELYSIUM_PUBLIC_URL` is set on the server (see [Environment variables](environment-variables.md)).

## Several websites and environments

Under **Settings → Websites** you add as many websites as you need, for example Live, Staging and Dev. Pages and elements can be restricted to some of them. Such a page or element only reaches a website that names its environment:

```bash
curl "https://cms.example.com/page/new-area?env=Staging"
curl -H "X-Elysium-Env: Staging" https://cms.example.com/page/new-area
```

For every other caller a restricted page does not exist: it answers `404` and is missing from the navigation, the routes and the sitemap.

> **Warning:** The environment name is not a secret. Anyone who knows it can fetch restricted pages and elements. For something confidential, keep the page a draft or make delivery token-only.

## Live updates

Your website can learn about published changes without polling. Include the script from the CMS and reload the open page when it reports a change:

```html
<script src="https://cms.example.com/live.js"></script>
<script>
  elysiumLive.onChange((change) => {
    // change = { event: 'publish' | 'unpublish' | 'update' | 'move' | 'delete', pageId, path }
    reloadPage();
  });
</script>
```

The script keeps a connection to `GET /api/delivery/events` (server-sent events) and reconnects on its own. The channel only says *that* something changed, never the content, and nothing about drafts. When the page is not visible to visitors yet (for example scheduled for later), `pageId` and `path` are `null`. The channel exists only while delivery is public. Behind a CDN, clear its cache too, for example with a webhook.

## Sitemap and robots.txt

```bash
curl https://cms.example.com/sitemap.xml
curl https://cms.example.com/robots.txt
```

Both are generated for the website named "Live" (otherwise the first one under **Settings → Websites**). The sitemap lists every visible page with language versions (`hreflang`) and leaves out pages with `noIndex`. For another website, add `?frontend=Staging` and send a Delivery token (`Authorization: Bearer …`); without a token you get the files of the default website, so the staging address stays private. Your website can pass both through unchanged. Edit the content of robots.txt under **Settings → Sitemap & robots.txt**; `{sitemap}` is replaced by the sitemap address.

## All endpoints

Every endpoint with its parameters, the response shapes, the scripts for websites and the error codes are in the [Delivery API reference](delivery-api.md).
