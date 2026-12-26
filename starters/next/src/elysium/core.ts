/**
 * Elysium CMS – der Kern dieser Vorlage, unabhängig vom Framework.
 *
 * Hier steht alles, was jedes Frontend braucht: Seiten laden (samt Weiterleitungen), Links und Bilder prüfen und
 * aufbereiten, Richtext in eine sichere Baumform bringen, die Vorschau im Backend anbinden, Live-Updates empfangen
 * und Formulare abschicken. Die Komponenten der Vorlage rufen nur diese Funktionen auf.
 *
 * Die Datei ist in allen Vorlagen (Nuxt, Next, React, Vue, Angular) dieselbe.
 */
import type { ElysiumLink, ElysiumMedia, ElysiumNavItem, ElysiumPageResponse, ElysiumRichText, ElysiumRichTextNode } from '../types/elysium';

/** Wo das CMS läuft und für welche Umgebung dieses Frontend steht (Live, Staging, Dev) */
export interface ElysiumConfig {
  /** Adresse des CMS, z. B. http://localhost:4000 */
  url: string;
  /** Name der Umgebung wie unter Einstellungen → Frontends – für Elemente und Seiten, die nur dort erscheinen */
  env?: string;
}

/** Ein Element der Seite oder ein verschachteltes Element (in Spalten) – so allgemein, wie es die Zuordnung braucht */
export interface ElysiumAnyElement {
  id: number | string;
  type: string;
  anchor?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
}

/** Schrägstriche am Ende weg – ohne regulären Ausdruck: Der braucht bei Zehntausenden Schrägstrichen in der Adresse Sekunden */
const withoutTrailingSlashes = (path: string) => {
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end--;
  return path.slice(0, end);
};

export const baseUrl = (config: ElysiumConfig) => withoutTrailingSlashes(config.url);

// ---------------------------------------------------------------- Links

/**
 * Zweite Verteidigungslinie für Adressen aus dem CMS: nur http(s), mailto:, tel:, Pfade und Anker.
 * (Das Backend prüft beim Speichern – das Frontend verlässt sich nicht darauf, z. B. bei „javascript:“.)
 */
export function safeUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const value = url.trim();
  // Backslash und Steuerzeichen lesen Browser in Adressen wie „/“ oder gar nicht – aus „/\\fremd“ würde „//fremd“
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return undefined;
  return /^(https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i.test(value) ? value : undefined;
}

/** Ein Pfad der eigenen Website nach denselben Regeln wie `safeUrl` – „//fremd“ oder „/\\fremd“ sind keiner */
const safePath = (path: unknown) => {
  const value = safeUrl(path);
  return value?.startsWith('/') ? value : undefined;
};

/** Ein Link-Feld so aufbereitet, wie ihn das Frontend braucht: `to` für Seiten der eigenen Website, sonst `href` */
export type LinkTarget = { to: string; newTab: boolean; label: string } | { href: string; newTab: boolean; label: string };

export function linkTarget(link: ElysiumLink | null | undefined): LinkTarget | null {
  if (!link) return null;
  if (link.type === 'page') {
    const to = safePath(link.path);
    return to ? { to, newTab: !!link.newTab, label: link.title } : null;
  }
  const href = safeUrl(link.url);
  return href ? { href, newTab: !!link.newTab, label: link.url } : null;
}

// ---------------------------------------------------------------- Seiten laden

/** Läuft die Seite gerade in der Vorschau des Backends? (Der Editor hängt `?elysium-preview` an.) */
export function isPreview(search: string | URLSearchParams | Record<string, unknown> | null | undefined): boolean {
  if (!search) return false;
  if (typeof search === 'string') return new URLSearchParams(search).has('elysium-preview');
  if (search instanceof URLSearchParams) return search.has('elysium-preview');
  return Object.hasOwn(search, 'elysium-preview') && search['elysium-preview'] !== undefined;
}

/** Pfad der Website → Pfad der Auslieferung: „/“ → „/page“, „/produkte/“ → „/page/produkte“ */
export const apiPath = (routePath: string) => `/page${routePath === '/' ? '' : withoutTrailingSlashes(routePath)}`;

/**
 * Was als Pfad ans CMS gehen darf: beginnt mit einem „/“ und ist nur ein Pfad. Pfade mit „..“ (auch kodiert) oder
 * Backslash würden dort auf andere Endpunkte zeigen, „?“ und „#“ an der Anfrage Parameter ändern. Steuerzeichen wie
 * Tab oder Zeilenumbruch (auch kodiert, „%09“, „%0A“) lassen Browser und Server weg oder lesen sie anders.
 */
export function isSafePath(routePath: string): boolean {
  let decoded = routePath;
  try {
    decoded = decodeURIComponent(routePath);
  } catch {
    return false;
  }
  return (
    routePath.startsWith('/') &&
    !routePath.startsWith('//') &&
    !/[?#]/.test(routePath) &&
    !/(^|[\\/])\.\.?([\\/]|$)/.test(decoded) &&
    !decoded.includes('\\') &&
    // „decoded“ enthält auch die rohen Zeichen
    !/[\u0000-\u001f\u007f]/.test(decoded)
  );
}

/** Eine Liste von Pfaden der eigenen Website ohne die Einträge, deren Pfad keiner ist */
const withSafePath = <T extends { path: string }>(links: T[] | undefined): T[] => (links ?? []).filter((link) => safePath(link.path) !== undefined);

/** Navigation ohne Seiten, deren Pfad keiner ist – Einträge der Art „Link“ zeigen auf ihre Adresse (siehe navHref) */
const navWithSafePaths = (items: ElysiumNavItem[]): ElysiumNavItem[] =>
  items.filter((item) => item.kind === 'link' || safePath(item.path) !== undefined).map((item) => ({ ...item, children: navWithSafePaths(item.children ?? []) }));

/**
 * Pfade aus dem CMS, auf die die Vorlage mit dem Link ihres Routers zeigt (Navigation, Brotkrumen, Unterseiten,
 * Sprachfassungen), nach denselben Regeln wie jeder andere Link: Was der Browser als fremde Adresse liest
 * („//fremd“, „/\\fremd“), fällt weg.
 */
export function safePagePaths(data: ElysiumPageResponse): ElysiumPageResponse {
  const page = { ...data.page, alternates: withSafePath(data.page.alternates), breadcrumbs: withSafePath(data.page.breadcrumbs), children: withSafePath(data.page.children) };
  return data.navigation ? { ...data, page, navigation: navWithSafePaths(data.navigation) } : { ...data, page };
}

export type PageResult =
  | { kind: 'page'; data: ElysiumPageResponse }
  /** `external`: Ziel auf einer anderen Website – nur der Browser wird dorthin geschickt, nie der Server */
  | { kind: 'redirect'; to: string; status: 301 | 302; external: boolean }
  | { kind: 'not-found' }
  /** Das CMS ist nicht erreichbar oder antwortet nicht wie ein CMS – die Seite kann es trotzdem geben */
  | { kind: 'error' };

/** So lange wartet das Frontend höchstens auf das CMS (danach: `error` statt einer Seite, die nie fertig wird) */
const TIMEOUT_MS = 10_000;

/** Signal, das nach TIMEOUT_MS abbricht – ein eigenes Signal des Aufrufers gilt zusätzlich */
function withTimeout(signal?: AbortSignal | null): AbortSignal | undefined {
  // Sehr alte Browser (Safari vor 16) kennen AbortSignal.timeout nicht – dann ohne Zeitgrenze statt gar nicht
  if (typeof AbortSignal.timeout !== 'function') return signal ?? undefined;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  if (!signal) return timeout;
  // Ältere Browser kennen AbortSignal.any nicht – dort gilt das Signal des Aufrufers allein
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal;
}

/**
 * Lädt die Seite zu einem Pfad der Website.
 * - Gibt es sie unter einer anderen Adresse (umbenannt, verschoben, andere Schreibweise), kommt `redirect` zurück.
 * - Weiterleitungen aus dem CMS kommen als `redirect` – auf dem Server mit dem Status aus dem CMS (301 oder 302), auf
 *   eine andere Website mit `external: true`.
 * - Kennt das CMS die Adresse nicht (oder ist die Seite ein Entwurf), ist das Ergebnis `not-found`.
 * - Ist das CMS nicht erreichbar, gestört, verlangt es einen Token oder antwortet etwas anderes an seiner Stelle, ist
 *   es `error` – die Website zeigt dafür keine „Seite nicht gefunden“ (Suchmaschinen würden die Seite sonst aus dem
 *   Index nehmen). Nach 10 Sekunden ohne Antwort ebenso.
 * Die Funktion wirft nie.
 */
export async function loadPage(config: ElysiumConfig, routePath: string, init?: RequestInit): Promise<PageResult> {
  if (!isSafePath(routePath)) return { kind: 'not-found' };
  const base = baseUrl(config);
  const query = config.env ? `?env=${encodeURIComponent(config.env)}` : '';
  let res: Response;
  try {
    res = await fetch(`${base}${apiPath(routePath)}${query}`, {
      // Auf dem Server (SSR) kommt eine Weiterleitung des CMS selbst zurück – mit ihrem echten Status und Ziel. Im
      // Browser folgt fetch ihr (eine nicht gefolgte Weiterleitung wäre dort nicht lesbar).
      redirect: typeof window === 'undefined' ? 'manual' : 'follow',
      ...init,
      signal: withTimeout(init?.signal),
      headers: { accept: 'application/json', ...init?.headers },
    });
  } catch {
    return { kind: 'error' };
  }
  // Antworten zählen nur, wenn sie wirklich vom CMS stammen (z. B. nicht nach einer Umleitung auf eine andere Adresse –
  // steht das CMS inzwischen unter https, gehört die neue Adresse in die Einstellungen dieser Website)
  try {
    if (res.url && new URL(res.url).origin !== new URL(base).origin) return { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
  if (res.status >= 500) return { kind: 'error' };
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    // Kein JSON: Hier antwortet nicht das CMS (Fehlerseite eines Proxys, Wartungsseite)
    return { kind: 'error' };
  }

  const redirect = (json as { redirect?: { to?: unknown; status?: unknown } } | null)?.redirect;
  if (redirect) {
    const to = safeUrl(redirect.to);
    const status = redirect.status === 302 ? 302 : 301;
    if (to && /^https?:\/\//i.test(to)) return { kind: 'redirect', to, status, external: true };
    if (to?.startsWith('/')) return { kind: 'redirect', to, status, external: false };
    return { kind: 'not-found' };
  }

  const data = json as ElysiumPageResponse | null;
  // Nur „gibt es nicht“ (404) und „gibt es nicht mehr“ (410) sind ein 404 der Website. Token nötig (401), Auslieferung
  // nicht öffentlich (403), zu viele Anfragen (429) & Co. sagen nichts darüber, ob es die Seite gibt.
  if (!res.ok) return res.status === 404 || res.status === 410 ? { kind: 'not-found' } : { kind: 'error' };
  if (!data?.page || typeof data.page.path !== 'string') return { kind: 'error' };
  const current = withoutTrailingSlashes(routePath) || '/';
  if (data.page.path.toLowerCase() !== current.toLowerCase()) {
    // Nie auf eine fremde Website: Die richtige Adresse muss ein Pfad dieser Website sein
    const to = safePath(data.page.path);
    if (!to) return { kind: 'error' };
    // Im Browser ist fetch hierher womöglich einer Weiterleitung des CMS gefolgt, deren Art es nicht verrät – dann
    // vorsichtshalber vorübergehend. Ohne Weiterleitung ist es dieselbe Seite unter ihrer richtigen Adresse: dauerhaft.
    return { kind: 'redirect', to, status: res.redirected ? 302 : 301, external: false };
  }
  return { kind: 'page', data: safePagePaths(data) };
}

/** Seiten der Art „Link“ führen auf eine andere Adresse – das Ziel, wenn es eines gibt */
export const linkPageTarget = (data: ElysiumPageResponse | null | undefined) => (data?.page.kind === 'link' ? safeUrl(data.page.meta.url) : undefined);

/**
 * Führt `target` wieder auf die Seite unter `current` (volle Adresse)? Groß- und Kleinschreibung, „/“ am Ende, Query
 * und Anker zählen nicht – so lädt das CMS die Seite auch. Eine Seite der Art „Link“, die auf sich selbst zeigt,
 * schickte den Browser sonst endlos im Kreis.
 */
export function isCurrentUrl(target: string, current: string): boolean {
  try {
    const to = new URL(target, current);
    const here = new URL(current);
    const path = (url: URL) => withoutTrailingSlashes(url.pathname).toLowerCase();
    return to.origin === here.origin && path(to) === path(here);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Kopfangaben, Navigation

export interface PageHead {
  title: string;
  description?: string;
  robots?: string;
  ogImage?: string;
  lang: string;
  alternates: { lang: string; path: string }[];
}

/** Titel, Beschreibung und Sprachfassungen einer Seite für den `<head>` */
export function pageHead(data: ElysiumPageResponse): PageHead {
  const { page, site } = data;
  return {
    title: page.meta.seoTitle ? `${page.meta.seoTitle} · ${site.name}` : site.name,
    description: page.meta.seoDescription || undefined,
    robots: page.meta.noIndex ? 'noindex, nofollow' : undefined,
    ogImage: page.meta.ogImage ? imageUrl(page.meta.ogImage, 1200, 630, 'jpeg') : undefined,
    lang: page.lang,
    alternates: page.alternates ?? [],
  };
}

/** Startseite der gerade gezeigten Sprache */
export const homePath = (data: ElysiumPageResponse | null | undefined) => (data && data.page.lang !== data.site.defaultLanguage ? (safePath(`/${data.page.lang}`) ?? '/') : '/');

/** Ist dieser Eintrag der Navigation die aktuelle Seite oder liegt sie darunter? */
export const isActivePath = (itemPath: string, currentPath: string) => itemPath !== '/' && (currentPath === itemPath || currentPath.startsWith(`${itemPath}/`));

/** Adresse eines Navigations-Eintrags der Art „Link“ */
export const navHref = (item: ElysiumNavItem) => safeUrl(item.url);

// ---------------------------------------------------------------- Bilder

/** Bild-Adresse in Wunschgröße (das CMS erzeugt die Varianten beim ersten Abruf) */
export function imageUrl(media: ElysiumMedia, w: number, h?: number, format: 'webp' | 'avif' | 'jpeg' = 'webp'): string {
  const q = new URLSearchParams({ w: String(w), format });
  if (h) q.set('h', String(h));
  return `${media.url}?${q}`;
}

/** Adresse einer Datei, die kein Bild ist (Download-Link) – nach denselben Regeln wie jede Adresse aus dem CMS */
export const fileUrl = (media: ElysiumMedia | null | undefined) => safeUrl(media?.url);

export const isImage = (media: ElysiumMedia | null | undefined): media is ElysiumMedia => !!media && typeof media.mime === 'string' && media.mime.startsWith('image/');

export interface ImageAttrs {
  src: string;
  srcset: string;
  sizes: string;
  alt: string;
  width: number;
  height: number | undefined;
  /** Zuschnitt um den Fokuspunkt, den die Redaktion gesetzt hat */
  objectPosition: string;
}

/** Alles für ein `<img>`: Varianten in drei Größen, Maße und Fokuspunkt. `ratio` = Breite / Höhe für einen festen Zuschnitt. */
export function imageAttrs(media: ElysiumMedia, opts: { width?: number; ratio?: number; sizes?: string } = {}): ImageAttrs {
  const width = opts.width ?? 1200;
  const { ratio } = opts;
  const heightFor = (w: number) => (ratio ? Math.round(w / ratio) : undefined);
  return {
    src: imageUrl(media, width, heightFor(width)),
    srcset: [0.5, 1, 1.5]
      .map((f) => Math.round(width * f))
      .map((w) => `${imageUrl(media, w, heightFor(w))} ${w}w`)
      .join(', '),
    sizes: opts.sizes ?? '100vw',
    alt: media.alt ?? '',
    width,
    height: heightFor(width) ?? (media.width && media.height ? Math.round((width * media.height) / media.width) : undefined),
    objectPosition: `${(media.focus?.x ?? 0.5) * 100}% ${(media.focus?.y ?? 0.5) * 100}%`,
  };
}

// ---------------------------------------------------------------- Richtext

/**
 * Richtext kommt als strukturiertes JSON (TipTap/ProseMirror), nie als HTML. `richText` macht daraus einen kleinen
 * Baum aus erlaubten Tags, den jedes Framework ohne `innerHTML` darstellt – Text bleibt immer Text.
 */
export type RichNode = string | RichElement;
export interface RichElement {
  tag: string;
  attrs?: Record<string, string>;
  /** Ausrichtung eines Absatzes oder einer Überschrift; ohne Angabe steht der Text am Anfang der Zeile */
  align?: 'center' | 'end';
  /** Gesetzt bei Links auf Seiten der eigenen Website – dafür nimmt das Frontend den Link seines Routers */
  to?: string;
  children: RichNode[];
}

const RICH_BLOCK: Record<string, string> = {
  paragraph: 'p',
  bulletList: 'ul',
  orderedList: 'ol',
  listItem: 'li',
  blockquote: 'blockquote',
  codeBlock: 'pre',
  horizontalRule: 'hr',
  hardBreak: 'br',
};
const RICH_MARK: Record<string, string> = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code' };

/** Nur bekannte Werte – was sonst im JSON steht, landet nie im Stil der Seite */
const richAlign = (node: ElysiumRichTextNode): Pick<RichElement, 'align'> => {
  const align = node.attrs?.textAlign;
  return align === 'center' || align === 'end' ? { align } : {};
};

function richNode(node: ElysiumRichTextNode | null | undefined, path: string, field: string | undefined): RichNode | null {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'text') {
    const text = typeof node.text === 'string' ? node.text : '';
    // Jeder Textabschnitt bekommt seinen Pfad im JSON → in der Vorschau direkt bearbeitbar, die Formatierung bleibt
    let out: RichNode = field ? { tag: 'span', attrs: { 'data-elysium-field': `${field}.${path}` }, children: [text] } : text;
    for (const mark of node.marks ?? []) {
      if (mark.type === 'link') {
        // Dieselben Regeln wie für jede Adresse aus dem CMS – was nicht durchkommt, bleibt einfacher Text
        const href = safeUrl(mark.attrs?.href);
        if (href?.startsWith('/')) out = { tag: 'a', to: href, children: [out] };
        else if (href) {
          const attrs: Record<string, string> = { href, rel: 'noopener' };
          if (mark.attrs?.target === '_blank') attrs.target = '_blank';
          out = { tag: 'a', attrs, children: [out] };
        }
      } else if (Object.hasOwn(RICH_MARK, mark.type)) out = { tag: RICH_MARK[mark.type]!, children: [out] };
    }
    return out;
  }
  const children = (node.content ?? []).map((child, i) => richNode(child, `${path}.content.${i}`, field)).filter((n): n is RichNode => n !== null);
  if (node.type === 'heading') {
    const level = Number(node.attrs?.level);
    return { tag: `h${Math.min(6, Math.max(2, Number.isFinite(level) ? level : 2))}`, ...richAlign(node), children };
  }
  if (node.type === 'paragraph') return { tag: 'p', ...richAlign(node), children };
  // Nummerierte Liste, die nicht bei 1 beginnt
  const start = Number(node.attrs?.start);
  if (node.type === 'orderedList' && Number.isInteger(start) && start > 1) return { tag: 'ol', attrs: { start: String(start) }, children };
  // nur eigene Einträge der Liste – „constructor“ & Co. sind keine erlaubten Typen
  return Object.hasOwn(RICH_BLOCK, node.type) ? { tag: RICH_BLOCK[node.type]!, children } : null;
}

/** `field`: Feldpfad (z. B. „body“) – macht die Texte in der Vorschau des Backends direkt bearbeitbar */
export function richText(doc: ElysiumRichText | null | undefined, field?: string): RichNode[] {
  return (doc?.content ?? []).map((node, i) => richNode(node, `content.${i}`, field)).filter((n): n is RichNode => n !== null);
}

// ---------------------------------------------------------------- Elemente

/**
 * Feldpfad-Präfix eines Elements für die Inline-Bearbeitung: oben auf der Seite leer, verschachtelt (z. B. in Spalten)
 * „left.<id>.data.“ – so ändert der Editor den Text im richtigen Element.
 */
export const fieldPrefix = (el: ElysiumAnyElement, nested: boolean, prefix = '') => (nested ? `${prefix}${el.id}.data.` : '');

/**
 * Galerie-Raster, das ohne Lücke aufgeht: Wo es passt, bekommt das erste Bild die vierfache Fläche
 * (3 Spalten bei 3, 6, 9 … Bildern; 4 Spalten bei 5, 9, 13 …), sonst stehen alle gleich groß nebeneinander.
 */
export function galleryLayout(count: number): { columns: number; featured: boolean } {
  if (count >= 3 && (count - 3) % 3 === 0) return { columns: 3, featured: true };
  if (count >= 5 && (count - 5) % 4 === 0) return { columns: 4, featured: true };
  return { columns: count <= 2 ? Math.max(count, 1) : count % 4 === 0 ? 4 : count % 3 === 0 ? 3 : count % 5 === 0 ? 5 : 4, featured: false };
}

/** Was die automatische Darstellung („Generic“) aus den Daten eines unbekannten Inhaltstyps herausliest */
export interface GenericParts {
  title?: { key: string; value: string };
  texts: { key: string; value: string }[];
  docs: { key: string; value: ElysiumRichText }[];
  images: ElysiumMedia[];
  links: ElysiumLink[];
  lists: { key: string; items: GenericParts[] }[];
  nested: { key: string; elements: ElysiumAnyElement[] }[];
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isMediaValue = (v: unknown): v is ElysiumMedia => isObject(v) && typeof v.url === 'string' && typeof v.mime === 'string';
const isLinkValue = (v: unknown): v is ElysiumLink => isObject(v) && (v.type === 'page' || v.type === 'url');
const isDocValue = (v: unknown): v is ElysiumRichText => isObject(v) && v.type === 'doc';
const isElementValue = (v: unknown): v is ElysiumAnyElement => isObject(v) && typeof v.type === 'string' && isObject(v.data);

/**
 * Inhaltstypen ohne eigene Komponente – etwa einen, der gerade erst im CMS angelegt wurde – stellt die Vorlage
 * automatisch dar. Die Felder werden an ihrem Inhalt erkannt: der erste kurze Text wird Überschrift, weitere Texte
 * Absätze; Bilder, Links, Listen und verschachtelte Elemente bekommen ihren Platz.
 */
export function genericParts(data: Record<string, unknown> | null | undefined, prefix = '', locale = 'de-DE'): GenericParts {
  const out: GenericParts = { texts: [], docs: [], images: [], links: [], lists: [], nested: [] };
  for (const [name, value] of Object.entries(data ?? {})) {
    if (name.startsWith('_')) continue;
    const key = `${prefix}${name}`;
    if (typeof value === 'string') {
      const text = value.trim();
      if (!text) continue;
      if (/^\d{4}-\d{2}-\d{2}$/.test(text)) out.texts.push({ key, value: new Date(`${text}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' }) });
      // Technische Auswahlwerte („brand“, „left“) sind kein Inhalt
      else if (/^[a-z0-9_-]{1,24}$/.test(text)) continue;
      else if (!out.title && text.length <= 140) out.title = { key, value: text };
      else out.texts.push({ key, value: text });
    } else if (typeof value === 'number') out.texts.push({ key, value: value.toLocaleString(locale) });
    else if (isMediaValue(value)) out.images.push(value);
    else if (isLinkValue(value)) out.links.push(value);
    else if (isDocValue(value)) out.docs.push({ key, value });
    else if (Array.isArray(value) && value.length) {
      if (value.every(isElementValue)) out.nested.push({ key, elements: value });
      else if (value.every(isObject)) out.lists.push({ key, items: value.map((item, i) => genericParts(item, `${key}.${i}.`, locale)) });
      else if (value.every((v) => typeof v === 'string')) out.texts.push({ key, value: value.join(' · ') });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Vorschau, Statistiken, Live-Updates (nur im Browser)

declare global {
  interface Window {
    elysium?: { inEditor: boolean; onUpdate: (cb: (json: ElysiumPageResponse) => void) => () => void };
  }
}

function loadScript(src: string, defer = false): HTMLScriptElement {
  const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
  if (existing) return existing;
  const script = document.createElement('script');
  script.src = src;
  script.defer = defer;
  document.head.appendChild(script);
  return script;
}

/**
 * Vorschau im Backend („Visuell bearbeiten“): lädt die Bridge und meldet ungespeicherte Änderungen aus dem Editor.
 * Nur dort – Besucher laden das Skript nie. Gibt eine Funktion zum Abmelden zurück.
 */
export function connectEditor(config: ElysiumConfig, onUpdate: (data: ElysiumPageResponse) => void): () => void {
  if (typeof window === 'undefined' || !isPreview(window.location.search)) return () => {};
  let off: (() => void) | undefined;
  let stopped = false;
  // Nicht nur „gibt es window.elysium?“: Ein Element mit dem Anker „elysium“ hieße im Browser genauso
  const bridge = () => (typeof window.elysium?.onUpdate === 'function' ? window.elysium : undefined);
  // Auch die Daten aus dem Editor gehen durch dieselben Regeln für Pfade wie eine geladene Seite
  const listen = () => {
    if (!stopped && !off) off = bridge()?.onUpdate((json) => onUpdate(safePagePaths(json)));
  };
  const script = loadScript(`${baseUrl(config)}/bridge.js`);
  if (bridge()) listen();
  else script.addEventListener('load', listen);
  return () => {
    stopped = true;
    script.removeEventListener('load', listen);
    off?.();
  };
}

/** Besucherstatistik ohne Cookies: meldet dem CMS jeden Seitenaufruf. In der Vorschau des Backends bleibt sie aus. */
export function trackVisits(config: ElysiumConfig): void {
  if (typeof window === 'undefined' || isPreview(window.location.search) || window.parent !== window) return;
  loadScript(`${baseUrl(config)}/visits.js`, true);
}

/**
 * Live-Updates: Wird im Backend etwas veröffentlicht, zurückgezogen oder verschoben, ruft das CMS `onChange` auf –
 * das Frontend lädt dann die gerade offene Seite neu, ohne dass Besucher neu laden müssen. In der Vorschau bleibt
 * das aus; dort kommen die Änderungen über die Bridge. Gibt eine Funktion zum Abmelden zurück.
 *
 * Die Verbindung steht nur, solange der Tab zu sehen ist: Jede offene Verbindung belegt eine der wenigen, die ein
 * Browser je Server gleichzeitig aufbaut (bei HTTP/1.1 sechs) – mit vielen Tabs im Hintergrund kämen Seiten, Bilder
 * und Formulare sonst nicht mehr durch. Wird der Tab wieder sichtbar, lädt er einmal nach, was er verpasst hat.
 */
export function onLiveChange(config: ElysiumConfig, onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof EventSource !== 'function' || window.parent !== window || isPreview(window.location.search)) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let source: EventSource | undefined;
  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(onChange, ms);
  };
  const visible = () => document.visibilityState !== 'hidden';
  const open = () => {
    source = new EventSource(`${baseUrl(config)}/api/delivery/events`);
    // Mehrere Änderungen kurz hintereinander (z. B. eine Veröffentlichung mehrerer Seiten) lösen nur einen Abruf aus.
    // Dazu eine zufällige Wartezeit: Nach einer Veröffentlichung fragen nicht alle Besucher im selben Moment beim CMS an.
    source.addEventListener('change', () => later(200 + Math.random() * 1500));
  };
  const close = () => {
    clearTimeout(timer);
    source?.close();
    source = undefined;
  };
  const onVisibility = () => {
    if (!visible()) close();
    else if (!source) {
      open();
      later(0);
    }
  };
  if (visible()) open();
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    close();
  };
}

// ---------------------------------------------------------------- Formulare (Extension „Formulare“)

export interface FormField {
  _uid?: string;
  label: string | null;
  type: 'text' | 'email' | 'tel' | 'textarea' | 'checkbox' | null;
  required: boolean | null;
}

/**
 * Daten des Elements „Formular“, so wie die Komponente sie liest. Steht hier und nicht in types/elysium.ts: Dort gibt
 * es „FormularData“ nur, solange die Extension „Formulare“ installiert ist – die Vorlagen bauen auch ohne sie.
 */
export interface FormularElementData {
  headline?: string | null;
  /** Einleitung (Richtext) */
  text?: ElysiumRichText | null;
  /** Einleitung als einfacher Text – so liefern sie CMS bis 0.9 (ohne `text`) */
  intro?: string | null;
  /** Felder, Knopf und Meldung des gewählten Formulars – das CMS liefert sie oben in den Daten des Elements mit */
  fields?: FormField[];
  submitLabel?: string | null;
  success?: string | null;
}

export type FormResult = { ok: true; message: string } | { ok: false; message: string; fields: Record<number, string> };

/**
 * Schickt ein Formular an das CMS. Geprüft wird dort auf dem Server – Fehlermeldungen je Feld kommen von dort zurück.
 * `website` ist das unsichtbare Feld gegen Spam (Menschen lassen es leer), `elapsedMs` die Zeit seit dem Anzeigen.
 * Antwortet das CMS nicht binnen 10 Sekunden, kommt die Meldung „hat nicht geklappt“.
 */
export async function submitForm(
  config: ElysiumConfig,
  elementId: number | string,
  body: { values: (string | boolean)[]; website: string; elapsedMs: number; lang?: string },
): Promise<FormResult> {
  // Eigene Meldungen nur, wenn das CMS keine schickt – auf Deutsch für deutsche Seiten, sonst Englisch (wie das CMS)
  const de = /^de(-|$)/i.test(body.lang ?? '');
  const failed = de ? 'Das hat leider nicht geklappt. Bitte versuch es später noch einmal.' : 'That did not work. Please try again later.';
  try {
    const res = await fetch(`${baseUrl(config)}/api/ext/forms/submit/${encodeURIComponent(String(elementId))}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: withTimeout(),
    });
    const json = (await res.json().catch(() => null)) as { message?: unknown; fields?: unknown } | null;
    const message = typeof json?.message === 'string' ? json.message : '';
    if (res.ok) return { ok: true, message: message || (de ? 'Vielen Dank! Deine Nachricht ist angekommen.' : 'Thank you! Your message has arrived.') };
    if (res.status === 429) return { ok: false, message: message || (de ? 'Das waren zu viele Versuche. Bitte warte einen Moment.' : 'Too many attempts. Please wait a moment.'), fields: {} };
    return { ok: false, message: message || failed, fields: isObject(json?.fields) ? (json.fields as Record<number, string>) : {} };
  } catch {
    return { ok: false, message: failed, fields: {} };
  }
}
