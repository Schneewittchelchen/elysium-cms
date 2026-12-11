/**
 * Baut die Dokumentation der Website: `node scripts/build-site-docs.mjs`
 *
 * Quelle sind die englischen Markdown-Dateien unter docs/en/ (auch auf GitHub lesbar) und docs/en/nav.json mit
 * Reihenfolge und Gruppen. Daraus entstehen statische Seiten unter site/docs/ im Aussehen der Website – die Website
 * wird ohne Build-Schritt ausgeliefert, deshalb liegen die erzeugten Seiten im Repo.
 *
 * Daneben entstehen site/llms.txt und site/llms-full.txt (Kurzfassung und ganze Doku für Sprachmodelle) und dieselbe
 * Kurzfassung als llms.txt in der Wurzel des Repos.
 *
 * `--check` ändert nichts und meldet, welche Seiten vom Stand der Quellen abweichen (Exit-Code 1).
 *
 * Markdown: bewusst nur, was die Doku braucht – Überschriften (##, ###), Absätze, Listen (eine Ebene Einrückung),
 * Code-Blöcke, Tabellen, Hinweise (> **Note:** …), Links, Bilder, `Code`, **fett**, *kursiv*. HTML in den Quellen
 * wird nie durchgereicht, sondern als Text gezeigt.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE_DIR = path.join(repo, 'docs', 'en');
export const SITE_DIR = path.join(repo, 'site');
export const SITE_URL = 'https://schneewittchelchen.github.io/elysium-cms/';
const REPO_URL = 'https://github.com/Schneewittchelchen/elysium-cms';

// ---------------------------------------------------------------- Markdown

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** „Fetching content“ → „fetching-content“ */
export const slugify = (s) => s.toLowerCase().replace(/`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Nur Adressen, die in eine Doku gehören: http(s), mailto, Anker und Pfade – nie „javascript:“ */
const safeHref = (href) => (/^(https?:\/\/|mailto:|#|\.{0,2}\/|[\w-]+\.md(#[\w-]*)?$|[\w-]+\/?(#[\w-]*)?$)/i.test(href) ? href : '#');

/**
 * Text einer Zeile: Code, Links, Bilder, fett, kursiv. `link(href)` macht aus einem Ziel in den Quellen
 * (z. B. `installation.md#docker`) die Adresse auf der Website.
 */
export function inline(text, link = (href) => href) {
  const parts = [];
  const keep = (html) => `\u0000${parts.push(html) - 1}\u0000`;
  let s = text
    // Code zuerst: sein Inhalt wird nicht weiter gedeutet
    .replace(/`([^`]+)`/g, (_m, code) => keep(`<code>${esc(code)}</code>`))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, src) => keep(`<img src="${esc(safeHref(link(src)))}" alt="${esc(alt)}" loading="lazy">`))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
      const target = safeHref(link(href));
      const external = /^https?:\/\//i.test(target);
      return keep(`<a href="${esc(target)}"${external ? ' rel="noopener"' : ''}>${inlineMarks(esc(label))}</a>`);
    });
  s = inlineMarks(esc(s));
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => parts[Number(i)]);
}
const inlineMarks = (escaped) => escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');

const CALLOUTS = { note: 'Note', tip: 'Tip', warning: 'Warning' };

/**
 * Markdown → HTML. Gibt außerdem die Überschriften der zweiten Ebene zurück (für „On this page“).
 */
export function renderMarkdown(markdown, link = (href) => href) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const headings = [];
  const ids = new Set();
  const uniqueId = (text) => {
    const base = slugify(text.replace(/[*_[\]()]/g, '')) || 'section';
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    return id;
  };
  let i = 0;
  const isBlank = (l) => l === undefined || /^\s*$/.test(l);
  const listItem = (l) => /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(l ?? '');

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }
    // Code-Block
    const fence = /^```([\w-]*)\s*$/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<div class="code"><button class="copy" type="button">Copy</button><pre${fence[1] ? ` data-lang="${esc(fence[1])}"` : ''}><code>${esc(body.join('\n'))}</code></pre></div>`);
      continue;
    }
    // Überschrift
    const heading = /^(#{2,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      const id = uniqueId(text);
      if (level === 2) headings.push({ id, text: text.replace(/`/g, '') });
      out.push(`<h${level} id="${id}">${inline(text, link)}<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${level}>`);
      i++;
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    // Tabelle
    if (/^\|.*\|\s*$/.test(line) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c, link)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c, link)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`,
      );
      continue;
    }
    // Hinweis oder Zitat
    if (/^>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      const text = body.join(' ').trim();
      const kind = /^\*\*(Note|Tip|Warning):?\*\*:?\s*/i.exec(text);
      const key = kind ? kind[1].toLowerCase() : 'note';
      out.push(`<aside class="callout ${key}"><strong>${CALLOUTS[key]}</strong><p>${inline(kind ? text.slice(kind[0].length) : text, link)}</p></aside>`);
      continue;
    }
    // Liste (mit einer Ebene Unterpunkte und Fortsetzungszeilen)
    const first = listItem(line);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const base = first[1].length;
      const items = [];
      while (i < lines.length) {
        const m = listItem(lines[i]);
        if (m && m[1].length === base) {
          items.push({ text: m[3], children: [] });
          i++;
        } else if (m && m[1].length > base && items.length) {
          items[items.length - 1].children.push(m[3]);
          i++;
        } else if (!isBlank(lines[i]) && /^\s+\S/.test(lines[i]) && items.length) {
          // eingerückte Fortsetzung des Punkts
          items[items.length - 1].text += ` ${lines[i].trim()}`;
          i++;
        } else break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((it) => `<li>${inline(it.text, link)}${it.children.length ? `<ul>${it.children.map((c) => `<li>${inline(c, link)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</${tag}>`);
      continue;
    }
    // Absatz
    const para = [];
    while (i < lines.length && !isBlank(lines[i]) && !/^(```|#{2,4}\s|>\s?|\|.*\|\s*$|---+\s*$)/.test(lines[i]) && !listItem(lines[i])) para.push(lines[i++].trim());
    out.push(`<p>${inline(para.join(' '), link)}</p>`);
  }
  return { html: out.join('\n'), headings };
}

// ---------------------------------------------------------------- Seiten

/** Kopfzeilen einer Markdown-Datei (title, description, updated) und ihr Text */
export function parseSource(raw) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(raw.replace(/\r\n?/g, '\n'));
  const meta = {};
  if (m) for (const line of m[1].split('\n')) {
    const kv = /^(\w+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^"(.*)"$/, '$1');
  }
  return { meta, body: m ? raw.replace(/\r\n?/g, '\n').slice(m[0].length) : raw };
}

/** Gruppen und Seiten in der Reihenfolge der Seitenleiste. Die erste Seite ist die Startseite der Doku (/docs/). */
export function loadNav() {
  const nav = JSON.parse(fs.readFileSync(path.join(SOURCE_DIR, 'nav.json'), 'utf8'));
  const pages = [];
  for (const group of nav) {
    for (const slug of group.pages) {
      const file = path.join(SOURCE_DIR, `${slug}.md`);
      if (!fs.existsSync(file)) throw new Error(`docs/en/nav.json nennt „${slug}“, aber docs/en/${slug}.md gibt es nicht.`);
      const { meta, body } = parseSource(fs.readFileSync(file, 'utf8'));
      for (const key of ['title', 'description']) if (!meta[key]) throw new Error(`docs/en/${slug}.md: „${key}“ fehlt in den Kopfzeilen.`);
      pages.push({ slug, group: group.title, title: meta.title, description: meta.description, updated: meta.updated ?? '', body, index: pages.length === 0 });
    }
  }
  const listed = new Set(pages.map((p) => p.slug));
  for (const file of fs.readdirSync(SOURCE_DIR)) {
    // Dateien mit „_“ sind Bausteine (z. B. _llms.md), keine Seiten
    if (file.endsWith('.md') && file !== 'README.md' && !file.startsWith('_') && !listed.has(file.slice(0, -3))) throw new Error(`docs/en/${file} steht nicht in docs/en/nav.json.`);
  }
  return { groups: nav, pages };
}

const ICON = `<rect width="32" height="32" rx="9" fill="#12a150"/><path d="M21.5 10.5h-9.5v11h9.5M12 16h7.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
const GITHUB_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>`;

/** Adresse einer Doku-Seite relativ zur Wurzel der Website */
const pagePath = (page) => (page.index ? 'docs/' : `docs/${page.slug}/`);

/** Eine fertige HTML-Seite */
export function renderPage(page, nav) {
  // Von dieser Seite zur Wurzel der Website und zur Wurzel der Doku
  const root = page.index ? '../' : '../../';
  const docs = page.index ? '' : '../';
  const bySlug = new Map(nav.pages.map((p) => [p.slug, p]));
  const hrefOf = (p) => (p.index ? docs || './' : `${docs}${p.slug}/`);
  const link = (href) => {
    const md = /^([\w-]+)\.md(#[\w-]*)?$/.exec(href);
    if (md) {
      const target = bySlug.get(md[1]);
      if (!target) throw new Error(`docs/en/${page.slug}.md verweist auf „${href}“ – diese Seite gibt es nicht.`);
      return `${hrefOf(target)}${md[2] ?? ''}`;
    }
    // Bilder der Website: images/… liegt unter site/images
    if (/^images\//.test(href)) return `${root}${href}`;
    return href;
  };
  const { html, headings } = renderMarkdown(page.body, link);
  const at = nav.pages.indexOf(page);
  const prev = nav.pages[at - 1];
  const next = nav.pages[at + 1];
  const url = `${SITE_URL}${pagePath(page)}`;
  const title = page.index ? 'Elysium CMS documentation' : `${page.title} – Elysium CMS docs`;
  const sidebar = nav.groups
    .map(
      (group) =>
        `<div class="group"><p>${esc(group.title)}</p>${group.pages
          .map((slug) => bySlug.get(slug))
          .map((p) => `<a href="${hrefOf(p)}"${p === page ? ' aria-current="page"' : ''}>${esc(p.title)}</a>`)
          .join('')}</div>`,
    )
    .join('\n        ');
  const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Elysium CMS', item: SITE_URL },
    { '@type': 'ListItem', position: 2, name: 'Docs', item: `${SITE_URL}docs/` },
    ...(page.index ? [] : [{ '@type': 'ListItem', position: 3, name: page.title, item: url }]),
  ] };

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(page.description)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:image" content="${SITE_URL}images/social-preview.png">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Elysium CMS">
<meta property="og:url" content="${url}">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${url}">
<script type="application/ld+json">${JSON.stringify(crumbs).replace(/</g, '\\u003c')}</script>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%2312a150'/%3E%3Cpath d='M21.5 10.5h-9.5v11h9.5M12 16h7.5' fill='none' stroke='%23fff' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E">
<script>{let t=null;try{t=localStorage.getItem('elysium-site-theme')}catch{}if(t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.dataset.theme='dark'}</script>
<link rel="stylesheet" href="${root}style.css">
</head>
<body>
<div class="sheet">

<nav>
  <div class="wrap">
    <a class="mark" href="${root}" aria-label="Elysium CMS home">
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">${ICON}</svg>
      Elysium CMS
    </a>
    <div class="links" id="menu">
      <a href="${docs || './'}" aria-current="page">Docs</a>
      <a href="${root}headless-cms-visual-editor/">Visual editor</a>
      <a href="${root}self-hosted-cms/">Self-hosted</a>
      <a href="${root}sqlite-cms/">SQLite</a>
      <a href="${root}ai-cms/">AI</a>
      <a href="${root}mcp-cms/">MCP</a>
      <a href="${root}cms-for-agencies/">Agencies</a>
      <button class="menu-theme js-theme" type="button"><span>Dark mode</span><span class="switch" aria-hidden="true"></span></button>
    </div>
    <button class="icon js-theme desk" type="button" aria-label="Switch between light and dark mode" title="Light / dark">
      <svg class="sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>
      <svg class="moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>
    </button>
    <a class="btn sm" href="${REPO_URL}">
      ${GITHUB_ICON}
      GitHub
    </a>
    <button class="icon burger" id="burger" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="menu">
      <svg class="open" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
      <svg class="close" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
    </button>
  </div>
</nav>

<div class="docs">
  <aside class="docs-nav">
    <details open>
      <summary>Documentation</summary>
      <div class="docs-groups">
        ${sidebar}
      </div>
    </details>
  </aside>

  <main class="docs-main">
    <p class="docs-crumb">${esc(page.group)}</p>
    <h1>${esc(page.title)}</h1>
    <p class="docs-lead">${inline(page.description)}</p>
    <div class="prose">
${html}
    </div>
    <div class="docs-foot">
      ${prev ? `<a class="prev" href="${hrefOf(prev)}"><span>Previous</span>${esc(prev.title)}</a>` : '<span></span>'}
      ${next ? `<a class="next" href="${hrefOf(next)}"><span>Next</span>${esc(next.title)}</a>` : '<span></span>'}
    </div>
    <p class="docs-edit"><a href="${REPO_URL}/blob/main/docs/en/${page.slug}.md" rel="noopener">Edit this page on GitHub</a></p>
  </main>

  <aside class="docs-toc">${headings.length > 1 ? `<p>On this page</p>${headings.map((h) => `<a href="#${h.id}">${esc(h.text)}</a>`).join('')}` : ''}</aside>
</div>

<footer>
  <div class="wrap">
    <a class="mark" href="${root}" style="font-size:15px">
      <svg width="20" height="20" viewBox="0 0 32 32" aria-hidden="true">${ICON}</svg>
      Elysium CMS
    </a>
    <span>© 2026 Nico Pabst · MIT License</span>
    <div class="f">
      <a href="${docs || './'}">Docs</a>
      <a href="${REPO_URL}">GitHub</a>
      <a href="${REPO_URL}/releases">Releases</a>
      <a href="https://buymeacoffee.com/schneewittelchen">Support</a>
      <a href="${root}impressum.html">Impressum</a>
      <a href="${root}datenschutz.html">Datenschutz</a>
    </div>
  </div>
</footer>
</div>
<script src="${docs}docs.js"></script>
</body>
</html>
`;
}

/** Kleines Skript für alle Doku-Seiten: Hell/Dunkel, Menü, Kopieren, Seitenleiste auf kleinen Bildschirmen */
const DOCS_JS = `{
  const root = document.documentElement;
  for (const t of document.querySelectorAll('.js-theme')) {
    t.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      if (next === 'dark') root.dataset.theme = 'dark'; else delete root.dataset.theme;
      try { localStorage.setItem('elysium-site-theme', next); } catch {}
    });
  }
  const nav = document.querySelector('nav');
  const burger = document.getElementById('burger');
  const setMenu = (open) => {
    nav.classList.toggle('open', open);
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  };
  burger.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  // Auf kleinen Bildschirmen ist die Seitenleiste eingeklappt
  const side = document.querySelector('.docs-nav details');
  const small = matchMedia('(max-width: 900px)');
  const fit = () => { if (side) side.open = !small.matches; };
  fit();
  small.addEventListener('change', fit);
  for (const b of document.querySelectorAll('.code .copy')) {
    b.addEventListener('click', async () => {
      const text = b.parentElement.querySelector('code').textContent;
      try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; }
      catch { b.textContent = 'Select & copy'; }
      setTimeout(() => { b.textContent = 'Copy'; }, 1600);
    });
  }
}
`;

/** Alle erzeugten Dateien: Pfad relativ zu site/ → Inhalt */
export function buildFiles() {
  const nav = loadNav();
  const files = new Map();
  for (const page of nav.pages) files.set(`${pagePath(page)}index.html`, renderPage(page, nav));
  files.set('docs/docs.js', DOCS_JS);
  // Für Sprachmodelle: Kurzfassung mit Verweisen (llms.txt) und die ganze Doku in einer Datei (llms-full.txt)
  const absolute = (md, from) =>
    md.replace(/\]\(([\w-]+)\.md(#[\w-]*)?\)/g, (_m, slug, hash) => {
      const target = nav.pages.find((p) => p.slug === slug);
      if (!target) throw new Error(`docs/en/${from}.md verweist auf „${slug}.md“ – diese Seite gibt es nicht.`);
      return `](${SITE_URL}${pagePath(target)}${hash ?? ''})`;
    });
  const intro = absolute(fs.readFileSync(path.join(SOURCE_DIR, '_llms.md'), 'utf8').replace(/\r\n?/g, '\n').trim(), '_llms');
  files.set(
    'llms.txt',
    `${intro}\n\n${nav.groups.map((g) => `## ${g.title}\n\n${g.pages.map((slug) => nav.pages.find((p) => p.slug === slug)).map((p) => `- [${p.title}](${SITE_URL}${pagePath(p)}): ${p.description}`).join('\n')}`).join('\n\n')}\n\n## Optional\n\n- [Complete documentation in one file](${SITE_URL}llms-full.txt)\n- [Source code](${REPO_URL})\n- [Releases](${REPO_URL}/releases)\n`,
  );
  // Dieselbe Kurzfassung im Repo selbst (llms.txt neben der README) – dort führen die Verweise auf die Markdown-Dateien
  const inRepo = (md) => md.replace(/\]\(([\w-]+)\.md(#[\w-]*)?\)/g, (_m, slug, hash) => `](docs/en/${slug}.md${hash ?? ''})`);
  files.set(
    '../llms.txt',
    `${inRepo(fs.readFileSync(path.join(SOURCE_DIR, '_llms.md'), 'utf8').replace(/\r\n?/g, '\n').trim())}\n\n${nav.groups.map((g) => `## ${g.title}\n\n${g.pages.map((slug) => nav.pages.find((p) => p.slug === slug)).map((p) => `- [${p.title}](docs/en/${p.slug}.md): ${p.description}`).join('\n')}`).join('\n\n')}\n\n## Optional\n\n- [Complete documentation in one file](${SITE_URL}llms-full.txt)\n- [Documentation on the website](${SITE_URL}docs/)\n- [Detailed reference in German](docs/referenz.md)\n`,
  );
  files.set('llms-full.txt', `${intro}\n\n${nav.pages.map((p) => `---\n\n# ${p.title}\n\nSource: ${SITE_URL}${pagePath(p)}\n\n${p.description}\n\n${absolute(p.body.trim(), p.slug)}`).join('\n\n')}\n`);
  // Sitemap: die Einträge der Doku ersetzen, alles andere bleibt
  const sitemapFile = path.join(SITE_DIR, 'sitemap.xml');
  const sitemap = fs.readFileSync(sitemapFile, 'utf8');
  const others = [...sitemap.matchAll(/ {2}<url>[\s\S]*?<\/url>\n/g)].map((m) => m[0]).filter((entry) => !entry.includes(`${SITE_URL}docs/`));
  const docs = nav.pages.map((p) => `  <url>\n    <loc>${SITE_URL}${pagePath(p)}</loc>\n${p.updated ? `    <lastmod>${p.updated}</lastmod>\n` : ''}  </url>\n`);
  files.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...others, ...docs].join('')}</urlset>\n`);
  return files;
}

/** Erzeugte Dateien, die fehlen, abweichen oder übrig sind (Pfade relativ zum Repo) */
export function outdated() {
  const files = buildFiles();
  const stale = [];
  for (const [rel, content] of files) {
    const file = path.join(SITE_DIR, rel);
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content) stale.push(`site/${rel}`);
  }
  for (const rel of existingDocsFiles()) if (!files.has(rel)) stale.push(`site/${rel} (überzählig)`);
  return stale;
}

function existingDocsFiles() {
  const dir = path.join(SITE_DIR, 'docs');
  const out = [];
  const walk = (d) => {
    for (const entry of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      if (entry.isDirectory()) walk(path.join(d, entry.name));
      else if (entry.name !== '.DS_Store') out.push(path.relative(SITE_DIR, path.join(d, entry.name)).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = outdated();
    if (stale.length) {
      console.error(`Die Doku der Website ist nicht auf dem Stand von docs/en:\n${stale.map((f) => `  ${f}`).join('\n')}\nNeu bauen mit: node scripts/build-site-docs.mjs`);
      process.exit(1);
    }
    console.log('Die Doku der Website ist auf dem Stand von docs/en.');
  } else {
    const files = buildFiles();
    for (const rel of existingDocsFiles()) if (!files.has(rel)) fs.rmSync(path.join(SITE_DIR, rel));
    for (const [rel, content] of files) {
      const file = path.join(SITE_DIR, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    console.log(`Doku gebaut: ${[...files.keys()].filter((f) => f.endsWith('index.html')).length} Seiten unter site/docs/, dazu llms.txt und llms-full.txt.`);
  }
}
