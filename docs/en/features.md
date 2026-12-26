---
title: Features
description: The complete list of what Elysium CMS can do – content, editing, visual editing, languages, media, publishing, AI, API, extensions and operations.
updated: 2026-12-24
---

This page lists every capability of Elysium CMS in one place, one line each. The heading of each group links to the page that explains it. What is not part of Elysium CMS yet is listed at the end.

## Content

Details: [Content model](content-model.md)

- **Page tree:** pages in a hierarchy, moved by drag and drop; paths are built from the tree and checked for duplicates and cycles.
- **Entry kinds:** page (with content), folder (groups pages, not fetchable) and link (a navigation entry that leads elsewhere).
- **Home page:** any normal page can be the home page with the path `/`; its subpages sit directly below it.
- **Hide in navigation** and a separate navigation title per page.
- **Duplicate pages,** including their translations (as drafts with their own address).
- **Scheduling:** "Online from" and "Offline from" per page and a period per element, checked on every request – no cron job.
- **Environments:** limit pages and elements to some websites (Live, Staging, Dev), selected with `?env=` or the `X-Elysium-Env` header.
- **Content types you define:** element types and record types with twelve field types – text, multi-line, rich text, number, yes/no, selection, date, link, file, repeater, nested elements and record reference.
- **Field rules:** required, maximum length, minimum and maximum, maximum entries, allowed nested types – checked on every save.
- **Nested elements** up to three levels deep, for columns and similar layouts.
- **Type groups** that filter the "Add element" dialog.
- **Seven starter element types** in a fresh installation: hero, text, text with image, FAQ, gallery, two columns, call to action.
- **Records (collections)** for news, products, team members and similar content, with their own delivery endpoints.
- **Record references** in page elements, delivered as the resolved, published records.
- **Templates:** save an element or a whole page and insert independent copies; new pages can start from a page template.
- **Global blocks:** maintain a block in one place and show it on many pages; changes apply without republishing the pages.
- **Redirects:** an automatic 301 when a page is moved or renamed (also per language), plus your own redirects.
- **SEO details** per page: SEO title, description, no-index, social media image.
- **Sitemap and robots.txt**, generated with the live domain and language variants; robots.txt content is editable.
- **Trash:** deleted pages and records stay 30 days and come back with their old IDs.
- **Quality check:** broken links, empty required fields, placeholder texts, missing alt texts and SEO details, empty pages, missing translations, long-unpublished changes, and external links checked on demand.
- **Full-text search** over published pages and records in the delivery API, and over working copies, records and files in the admin.
- **Export and import** of all pages, content, translations, content types and redirects as one JSON file, with or without files; "add" or "replace all".

## Editing

Details: [Content model](content-model.md)

- **Page editor:** elements as collapsed rows that open in place; sort, hide, copy, duplicate and delete them.
- **Text alignment** for paragraphs and headings: left, centered or right.
- **Links in rich text** to a page from the page tree or to any address, optionally in a new tab.
- **Works on phones and tablets:** the whole admin fits from 320 px width and can be used by touch.
- **Preview from your website:** an optional thumbnail of each element, rendered by your own frontend.
- **Copy and paste elements** between pages and browser tabs, with settings, translations and nested elements. Signing out empties this list.
- **Element settings:** visibility, period, environments, anchor and languages.
- **Working copy and live version:** saving never publishes; discard returns to the live version.
- **Versions:** every publication is kept and can be restored into the working copy; records keep their last 30.
- **Conflict detection:** if someone else saved the element or record you are editing, you are asked instead of overwriting.
- **Presence:** see who else has the page open.
- **Comments** on a page or a single element, with resolve and reopen; never delivered.
- **Command palette** (⌘K / Ctrl+K) to jump to any page or function and search texts, records and files; ⌘S saves.
- **Page picker:** wherever a page is chosen, a searchable page tree opens.
- **Customizable overview:** widgets in three sizes, arranged per user – key figures, quick access, recently edited, not yet published, scheduled, missing SEO details, activity, latest files, images without alt text, visitors, most visited pages, collections, trash, backup, webhooks, team, a private note, fetch content.
- **Guided tours** for new users, on the overview and on the first visit of each area; can be switched off under **My account**.
- **No lost work:** the browser asks before closing a tab with unsaved changes, and an expired sign-in can be renewed in a new tab before saving.
- **Interface in eight languages** (Deutsch, English, Français, Español, Italiano, Nederlands, 中文, 日本語), chosen per user.
- **Look:** light and dark mode, a choice of 16 primary colours, your own logo and favicon.
- **Built-in documentation** with 14 chapters for editors, developers and operators, plus a license page.

## Visual editing

Details: [Visual editing](visual-editing.md)

- **Your real website in the admin,** with the page tree beside it – Live, Staging, Dev or the bundled demo frontend.
- **Click a text and type;** text, multi-line and rich-text fields are editable in place.
- **Buttons and images:** click a button to edit its text and link, click an image to swap it.
- **Fields** on each element for everything that cannot be clicked, including settings.
- **Build pages in place:** add elements between existing ones, move, duplicate and delete them.
- **Save**, **Save & publish**, or save straight to a live page; ⌘S works in the preview.
- **Live while typing:** the website shows unsaved changes through `bridge.js` and `elysium.onUpdate`.
- **Works without the bridge** too, with a reload after saving.

## Multilingual

Details: [Multilingual content](multilingual.md)

- **Any number of languages;** the first is the default language, others get a path prefix such as `/en/`.
- **One tree for all languages:** titles, slugs, navigation titles, SEO details and element contents are translated.
- **Paths unique per language;** pages without a translation use the default language's slug.
- **Fallback** to the default language for missing translations (can be switched off).
- **`page.lang` and `page.alternates`** in every page response, for `hreflang`.
- **Elements only in some languages,** for content that must or must not appear in one country.
- **Outdated translations:** "Original changed" on an element when the original was edited after translating, confirmed with "Still fits".
- **Translation status** per language in the editor's language selector.
- **Global blocks translatable** like elements.
- **AI translation** of an element, a page, or the whole site (see AI).

## Media

Details: [Fetching content](fetching-content.md)

- **Uploads:** JPG, PNG, GIF, WebP, AVIF, PDF and MP4; the file type is detected from the bytes; SVG is blocked.
- **Folders,** nested up to six levels, with drag and drop.
- **Alt text** stored once per file and delivered everywhere.
- **Focal point** set by a click; crops follow it.
- **Image sizes on the fly:** `?w=`, `?h=`, `?format=webp|avif`, `?q=` on any image URL, up to 2560 px, cached.
- **Used in:** each file shows where it is used; deleting a file in use asks first.
- **Location data removed:** GPS data in EXIF and XMP is stripped from JPG, PNG, WebP and AVIF on upload, without re-encoding.
- **Protection:** images over 50 megapixels are refused; the number and rate of image variants are limited.

## Publishing

Details: [Content model](content-model.md#publications)

- **Publish and unpublish** pages and records; **Publish all** for every page with open changes.
- **Publications:** put several pages and records live together, now or at a set date, all or nothing.
- **Locked while scheduled:** pages and records in a scheduled publication can only be changed by people who may publish.
- **Drafts in the preview** with a Preview token and `?preview=1`.
- **Several websites** (Live, Staging, Dev) with a **View** button per page; their addresses stay in the admin and are not part of public responses.
- **Public or token-only delivery,** with configurable CORS origins.
- **Live updates:** visitors' pages learn about publications through Server-Sent Events (`live.js`).
- **Webhooks** for build hooks and cache purges, signed and retried.
- **Caching:** ETags and `304 Not Modified` for every public response; an optional CDN cache time (1 minute to 1 hour).

## Team and permissions

Details: [Roles and permissions](roles-and-permissions.md)

- **Users and roles;** three built-in roles and custom roles from 18 single permissions plus those of extensions.
- **Page areas:** limit a role to parts of the tree; it applies everywhere, including tokens and the AI.
- **No privilege escalation:** nobody grants permissions or areas they do not have; the last active administrator stays.
- **Invitations and reset links by email** (see Email).
- **Optional two-factor sign-in** with an authenticator app and recovery codes.
- **Passkeys** for sign-in without a password.
- **Sign-in throttling** per sender instead of locking accounts; an account is locked only by failures from many networks.
- **Activity log** of sign-ins, locks and changes to pages, users, roles, tokens and extensions, including actions of AI agents.
- **API tokens:** Delivery, Preview, Agent and Agent · read only, with optional expiry; revoked automatically when an account is secured again.

## AI

Details: [AI assistant](ai-assistant.md) and [MCP server](mcp.md)

- **Optional:** one switch under **Settings → AI**; everything else works without AI.
- **Page assistant:** describe a job in your own words – it creates and revises pages, element types and records, and cleans up drafts.
- **Plan first:** it shows what it will do and waits for confirmation (can be switched off).
- **Undo:** every job can be taken back completely; a history of all jobs is kept.
- **Take over an existing website:** rebuild up to 20 pages of an old site as drafts.
- **Fill with AI** on any element; **Revise element with AI** in visual editing.
- **Illustrations:** draws vector illustrations, saved as WebP in the media library and placed in image fields.
- **SEO details** filled in from the page content.
- **Translation** of an element, a page or the whole site; only missing or outdated translations if you like.
- **Help assistant:** answers questions about the admin with links to the built-in documentation.
- **MCP server** with 27 tools for pages, elements, records, media and translations, for Claude, Cursor or your own agent.
- **Same rights as the person:** the AI and agents work with the permissions and page area of their user; changes land in the working copy and the activity log.
- **Providers:** Claude Code or Codex on the server without an API key, or Anthropic, OpenAI, Google Gemini or any OpenAI-compatible service (Mistral, OpenRouter, Ollama …).

## For developers

Details: [Fetching content](fetching-content.md) and [Delivery API](delivery-api.md)

- **One request per page:** `GET /page/<path>` returns the page, its elements, breadcrumbs, child pages and the navigation.
- **Resolved content:** images with absolute URL, size, alt text and focal point; page links with their current path; records resolved.
- **Rich text as JSON,** never HTML.
- **Endpoints** for navigation, all routes (for static generation), pages by ID, records, redirects, search, sitemap and robots.txt.
- **Redirect responses** with `X-Elysium-Redirect` and a JSON body, so frontends can follow them.
- **TypeScript types** generated from your content types: `GET /api/delivery/types.ts`.
- **Component scaffold** for each content type in Nuxt, Next.js, React, Vue or Angular, with fields marked for visual editing.
- **Scripts for your website:** `bridge.js` (visual editing), `live.js` (live updates), `visits.js` (statistics).
- **Case-insensitive paths** and trailing slashes ignored.
- **CLI** for installation, users, passwords, sign-in protection, backups, export/import, updates and status.

## Website starters

Details: [Website starters](starters.md)

- **Five ready-made websites:** Nuxt and Next.js (rendered on the server), React, Vue and Angular (rendered in the browser).
- **Everything of a fresh installation shown:** all pages, the navigation and every element, working with visual editing.
- **Set up by the installer** next to your project, pointed at your CMS and registered as the website "Dev".
- **Shared core** for loading pages, redirects, safe links, image sizes, rich text without `innerHTML`, preview, live updates, statistics and forms.
- **Your types included:** `npm run types` refreshes them from the CMS.
- **Generic fallback** for content types without their own component.

## Extensions

Details: [Extensions](extensions.md) and [Forms](forms.md)

- **Written in TypeScript,** one folder per extension, switched on and off in the admin without a restart.
- **Extension points:** content types, record types, routes, permissions, settings, backend areas with tabs, tables, forms and buttons, dashboard widgets, editor actions, events and guards, delivery transforms, scheduled tasks, email, a content API and guarded outgoing requests.
- **Extension builder** in the admin for a first version, and uninstall to a recoverable folder.
- **Forms:** forms built in the admin, placed with an element, spam protection without captcha, submissions in the admin, by email or to a URL, automatic retention.
- **Webhooks** extension for a single signed notification URL.
- **Reading time** as a small example extension.
- **Page assistant** (`ai-pages`) for the AI features.

## Operations and security

Details: [Running in production](production.md), [Updating](updating.md), [Backups](backups.md) and [Security](security.md)

- **One Node.js process** with SQLite – no database server, no cloud service. If you prefer, [MySQL or MariaDB](database.md).
- **Installation** with `npx`, as a Docker image (amd64 and arm64) or from the repository; also unattended with a config file.
- **One-click updates:** each release is verified, tried on a copy of your data and backed up first; if it does not come up, the previous version returns.
- **Update notice:** **Settings** shows a dot when a new version is out; Elysium CMS looks on GitHub at most once a day, and `ELYSIUM_UPDATE_CHECK=false` turns that off.
- **Updates from the terminal** and rollback to the previous version.
- **Setup wizard** protected by a token from the server console, usable once; installation from the terminal with `npm run cli -- install`.
- **Daily backups** of the database and uploads, verified, the last seven kept; restore from the terminal.
- **Reverse-proxy support** with `ELYSIUM_PUBLIC_URL` and `ELYSIUM_TRUST_PROXY`.
- **Sessions** in `httpOnly`, `SameSite=Strict` cookies; passwords hashed with scrypt.
- **Request protection:** CSRF header for admin changes, security headers with a content security policy, CORS only for the delivery API, rate limits.
- **Outgoing requests guarded:** webhooks, extensions and AI providers cannot reach internal addresses in production.
- **Strict input checks:** all input validated against schemas and field definitions; rich text rebuilt against an allow-list; imports treated as untrusted.
- **Private data files:** the database is readable only by the service user.

## Statistics

Details: [Delivery API](delivery-api.md)

- **Cookie-free visitor statistics** under **Statistics**, for 7, 30 or 90 days or 12 months.
- **Figures:** visitors, page views, pages per visit, single-page visits, visit duration and visitors right now.
- **Pages and entry pages,** referring websites, campaigns via `utm_campaign`, device type, browser, system and language.
- **Events:** downloads and external links counted automatically; your own events via `data-elysium-event` or `elysiumVisits.event()`.
- **Reporting** with `visits.js` or a plain `POST /api/delivery/visit`.
- **Privacy:** only daily totals are stored; the visitor fingerprint uses a daily random value and is deleted the next day.
- **Permission** "View statistics" for the area and its overview widgets.

## Email

Details: [Email](email.md)

- **Sending services** Resend, Brevo and Mailjet with one key, or any SMTP server.
- **Forgot password?** on the sign-in page, with one-hour links that work once.
- **Invitations:** new users set their own password through a link valid for seven days.
- **Reset links** sent by an administrator from the user list.
- **Test email** and a **Send emails** switch that pauses all sending without losing the settings.
- **Configuration by environment variables** as an alternative to the admin.
- **Emails from extensions,** for example form submissions, in the recipient's language.

## Not included (yet)

- **Multilingual records:** records have one language for now.
- **Approval workflow:** there is no review step between editing and publishing; the permission to publish decides.
- **Several sites per installation:** one installation serves one website (with any number of environments and languages).
- **Other databases:** besides SQLite, Elysium CMS runs on [MySQL and MariaDB](database.md) – not on PostgreSQL or others.
- **Serverless hosting:** the CMS needs a process that keeps running and a persistent disk; your website itself can be hosted anywhere.
- **SVG uploads:** blocked on purpose; use PNG or WebP.
