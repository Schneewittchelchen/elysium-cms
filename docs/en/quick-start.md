---
title: Quick start
description: Install Elysium CMS with a ready-made website, edit a page right on the site and fetch it as JSON – in about five minutes.
updated: 2026-12-11
---

You need [Node.js](https://nodejs.org) 22 or newer. Everything else comes with the installer.

## 1. Install

```bash
npx --allow-git=all github:Schneewittchelchen/elysium-cms my-site
```

`--allow-git=all` is needed because npm 12 and newer only install packages straight from GitHub when you allow it.

The installer asks a few questions. For a first try, these answers work well:

- **Website starter:** pick the framework you know. The installer puts a ready-made website into `my-site-frontend`, next to the CMS.
- **Example pages:** yes. You get a small site with a home page, products and a few more pages to play with.
- **Extensions:** keep "Forms" switched on.

It then downloads the latest release, installs the dependencies and sets up your administrator account. At the end it offers to start the CMS and open the browser.

## 2. Start the CMS

If you did not let the installer start it:

```bash
cd my-site
npm start
```

The admin is at `http://localhost:4000/admin/` (the installer tells you the exact address; it picks another port when 4000 is taken). Sign in with the email and password you chose.

> **Tip:** The admin interface comes in eight languages. Choose yours under **My account → Interface language**. The example pages themselves are in German.

## 3. Start the website

In a second terminal, in the folder where you ran the installer (the website sits next to `my-site`):

```bash
cd my-site-frontend
npm run dev
```

The installer prints the address, for example `http://localhost:3000`. Open it: you see the example pages, rendered by your website and loaded from the CMS.

## 4. Edit a page on the website

1. In the admin, open **Visual editing** and pick a page on the left.
2. Your website appears in the middle. Click the headline and type.
3. A bar at the bottom collects your changes. Choose **Save & publish**.

Reload the website in its own tab: the change is live. If you leave the tab open while publishing, it updates by itself.

To add something new, use the dashed bar **Add element** between two elements and pick a content element.

## 5. Look at the JSON

Every published page is available under `/page` plus its path:

```bash
curl http://localhost:4000/page            # the home page
curl http://localhost:4000/page/produkte   # the example page "Produkte"
```

This is all your website needs. Each element has a `type` (the key of its content type) and `data` (its field values); the website maps every type to a component.

## Where to go next

- [Website starters](starters.md) – what is inside the website you just started and how to change it.
- [Content model](content-model.md) – pages, content elements, records and how to define your own content types.
- [Types and component scaffolds](types-and-scaffolds.md) – generated TypeScript types and a ready-made component for every content type.
- [Running in production](production.md) – when you want to put it on a server.
