---
title: Introduction
description: Elysium CMS is an open-source headless CMS that shows editors their real website to edit, and gives developers clean JSON.
updated: 2026-12-24
---

## What Elysium CMS is

Elysium CMS is a headless content management system you host yourself. Editors manage pages in a page tree and edit them on your real website, which the CMS shows right inside the admin: they click a headline and type. Developers get every page as plain JSON and build the website with the framework they like.

It runs as a single Node.js process with an SQLite database in one folder. There is no database server to set up ([MySQL or MariaDB](database.md) is optional), no cloud service to sign up for, and no price per editor. The licence is MIT.

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site
```

That command installs the CMS and, if you want, a ready-made website next to it. The [Quick start](quick-start.md) walks you through it in five minutes.

## Who it is for

- **Editors** who are not developers. They see the website, not a form that hopes to look right afterwards. Nothing they do can break the layout: they change texts, swap images and add the content elements a developer has defined.
- **Developers** who want a small, predictable API. One request returns a page with its elements, the navigation and everything resolved: images with sizes, links with current paths, rich text as structured JSON instead of HTML.
- **Agencies and freelancers** who hand a website over. One small installation per client, roles and page areas for the client's team, no licence talks.

## How it fits together

Elysium CMS has two sides:

- The **admin** is where content is created: page tree, content elements, media, translations, users. It is part of the CMS and runs in the browser.
- The **delivery API** hands the published content to your website as JSON. Your website asks for a page by its path and renders it.

```
GET https://cms.example.com/page/products   →   the page "Products" as JSON
```

Your website is a separate project. It can be one of the [website starters](starters.md) for Nuxt, Next.js, React, Vue or Angular, or anything else that can fetch JSON. It can be hosted anywhere, including Vercel, Netlify or Cloudflare Pages. The CMS itself needs a server or container that keeps running and a disk for its data.

For [visual editing](visual-editing.md), the admin shows your real website in a frame and talks to it through a small script. Editors change the page where they read it, and the change appears while they type. The public website has no login and no editing rights: the script only becomes active inside the admin, and changes are saved through the CMS.

## What you get

- **Visual editing of your own website** – inside the admin, with your design, your components, your framework.
- **Content you define yourself** – content types with text, rich text, images, links, selects, lists, nested elements and references to records.
- **Safe publishing** – a working copy next to the published version, version history, scheduled publishing, publishing several pages together.
- **Multilingual sites** – translated pages, addresses and navigation, with a hint when the original has changed.
- **A team** – roles from single permissions, page areas, two-factor sign-in and passkeys, invitations by email.
- **An AI assistant, if you want one** – it drafts pages, fills elements and translates, always as a proposal you confirm. Agents connect through the built-in MCP server with exactly one user's rights. Without AI, everything works the same.
- **A CMS that looks after itself** – daily verified backups and one-click updates that test themselves on a copy of your data and switch back if anything goes wrong.

The complete list is on the [Features](features.md) page.

## Where to go next

- [Quick start](quick-start.md) – install it and edit your first page.
- [Installation](installation.md) – the installer in detail, Docker, and running from source.
- [Website starters](starters.md) – start your website from a working project.
- [Fetching content](fetching-content.md) – the delivery API, if you build your website from scratch.
- [Running in production](production.md) – reverse proxy, backups and updates.

> **Note:** Elysium CMS is in beta and ready for production use. Until version 1.0, an update may change the API or the extension interface; the release notes say when your website or your own extensions need an adjustment.
