export type FieldType =
  | 'text'
  | 'textarea'
  | 'richtext'
  | 'number'
  | 'boolean'
  | 'select'
  | 'date'
  | 'link'
  | 'media'
  | 'repeater'
  | 'blocks'
  | 'record';

export interface FieldOption {
  value: string;
  label: string;
}

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  help?: string;
  placeholder?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: FieldOption[];
  multiple?: boolean;
  secret?: boolean;
  fields?: FieldDef[];
  maxItems?: number;
  allowedTypes?: string[];
  /** Für „record“: Datensatz-Typ, auf den verwiesen wird */
  recordType?: string;
}

export interface User {
  id: number;
  email: string;
  name: string;
  roles: { id: number; name: string }[];
  permissions: string[];
  pageMounts: number[] | null;
  /** Gewählte Sprache der Oberfläche; null = Standard (Deutsch) */
  uiLanguage: string | null;
  /** Führungen durch die Oberfläche: werden sie angeboten, und welche hat diese Person schon gesehen */
  tours: { offers: boolean; seen: string[] };
}

export type PageKind = 'page' | 'folder' | 'link';
export type PageStatus = 'draft' | 'published';

export interface PageMeta {
  seoTitle?: string;
  seoDescription?: string;
  noIndex?: boolean;
  ogImage?: number | null;
  navTitle?: string;
  linkUrl?: string;
  linkNewTab?: boolean;
}

export interface Page {
  id: number;
  parentId: number | null;
  sorting: number;
  title: string;
  slug: string;
  kind: PageKind;
  status: PageStatus;
  hiddenInNav: boolean;
  isHome: boolean;
  meta: PageMeta;
  path: string;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  publishAt: string | null;
  unpublishAt: string | null;
  /** Live ausgelieferte Version (null = noch nie veröffentlicht) */
  /** Nur in diesen Umgebungen (Frontends) ausliefern; leer = überall. Gilt auch für Unterseiten. */
  environments: string[];
  liveVersionId: number | null;
  /** Arbeitsstand weicht von der Live-Version ab */
  contentChanged: boolean;
  elementCount?: number;
  translations?: { lang: string; status: PageStatus }[];
}

export interface PageTranslation {
  pageId: number;
  lang: string;
  title: string;
  slug: string;
  meta: PageMeta;
  status: PageStatus;
  updatedAt: string;
  /** Bei wie vielen Elementen das Original nach dem Übersetzen geändert wurde (nur in der Seitenansicht) */
  outdated?: number;
}

export interface ElementSettings {
  /** Nur in diesen Sprachen zeigen (Kürzel); leer = in allen */
  languages?: string[];
  visibleFrom?: string | null;
  visibleUntil?: string | null;
  environments?: string[];
  anchor?: string;
  /** Globaler Block, von dem dieses Element Typ und Inhalt bekommt */
  blockId?: number | null;
}

/** Gespeicherte Elemente (oder der Inhalt einer ganzen Seite) zum Wiederverwenden */
export interface Template {
  id: number;
  name: string;
  kind: 'element' | 'page';
  /** Typen der enthaltenen Elemente */
  types: string[];
  createdAt: string;
  createdBy: string | null;
}

/** Inhalt, der an einer Stelle gepflegt wird und auf vielen Seiten erscheint */
export interface GlobalBlock {
  id: number;
  name: string;
  type: string;
  data: Record<string, unknown>;
  translations: Record<string, Record<string, unknown>>;
  createdAt: string;
  updatedAt: string;
  /** Anzahl der Seiten, auf denen er steht – und die davon, die man selbst sehen darf */
  usage: number;
  pages: { id: number; title: string }[];
}

export interface Element {
  id: number;
  pageId: number;
  type: string;
  sorting: number;
  data: Record<string, unknown>;
  hidden: boolean;
  settings: ElementSettings;
  translatedLanguages?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PageVersion {
  id: number;
  pageId: number;
  number: number;
  kind: 'publish' | 'backup';
  note: string;
  elementCount: number;
  createdAt: string;
  createdBy: { id: number; name: string } | null;
  live: boolean;
}

export interface PageDetail extends Omit<Page, 'translations'> {
  elements: Element[];
  translations: PageTranslation[];
}

export interface Language {
  code: string;
  name: string;
}

export interface Redirect {
  id: number;
  fromPath: string;
  toPageId: number | null;
  toUrl: string | null;
  statusCode: 301 | 302;
  auto: boolean;
  hits: number;
  lastHitAt: string | null;
  createdAt: string;
  target: string | null;
  targetTitle: string | null;
}

export interface ContentType {
  key: string;
  name: string;
  description: string;
  icon: string;
  group: string;
  /** 'element' = Baustein für Seiten, 'record' = eigenständige Datensätze */
  kind: 'element' | 'record';
  fields: FieldDef[];
  source: string;
  readOnly: boolean;
  /** false = steht nicht unter „Datensätze“ (eine Extension zeigt die Einträge in ihrem eigenen Bereich) */
  menu?: false;
  usage?: number;
}

export interface RecordType {
  key: string;
  name: string;
  icon: string;
  description: string;
  count: number;
}

export interface RecordItem {
  id: number;
  type: string;
  title: string;
  data: Record<string, unknown>;
  status: 'draft' | 'published';
  contentChanged: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: { id: number; name: string } | null;
}

export interface Media {
  id: number;
  filename: string;
  originalName: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string;
  url: string;
  focusX: number | null;
  focusY: number | null;
  /** Ordner in der Medienverwaltung, null = oberste Ebene */
  folderId: number | null;
  createdAt: string;
}

/** Aktion einer Extension im Seiten-Editor (an der Seite oder am Element) */
export interface EditorAction {
  extension: string;
  key: string;
  target: 'page' | 'element';
  label: string;
  hint: string | null;
  icon: string;
  /** KI-Funktion – wird mit dem KI-Farbverlauf hervorgehoben */
  ai: boolean;
  /** `translate`: übersetzt die Seite in die Sprache aus `input` – steht auch am Sprachumschalter */
  purpose: 'translate' | null;
  input: { label: string; placeholder: string | null; required: boolean; options: { value: string; label: string }[] | null } | null;
}

/** Eine Stelle, an der eine Datei eingesetzt ist */
export interface MediaUse {
  kind: 'page' | 'record' | 'setting';
  id: number | null;
  title: string;
  info: string;
  where: string[];
  liveOnly: boolean;
  to: string | null;
}

export interface MediaFolder {
  id: number;
  parentId: number | null;
  name: string;
  /** Namen von der obersten Ebene bis zu diesem Ordner */
  path: string[];
  /** Dateien direkt in diesem Ordner */
  files: number;
}

export interface Role {
  id: number;
  name: string;
  description: string;
  permissions: string[];
  isSystem: boolean;
  pageMounts: number[];
  userCount: number;
}

export interface Permission {
  key: string;
  label: string;
  group: string;
}

export interface AdminUser {
  id: number;
  email: string;
  name: string;
  isActive: boolean;
  isLocked: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** Authenticator-App eingeschaltet */
  twoFactor: boolean;
  /** Anzahl hinterlegter Passkeys */
  passkeys: number;
  roles: { id: number; name: string }[];
  /** Sprache der Oberfläche; null = Standard (Deutsch) */
  uiLanguage: string | null;
  /** Offene Einladung (noch kein Passwort gesetzt); `expired`: der Link gilt nicht mehr */
  invitation: { sentAt: string; expired: boolean } | null;
}

export interface ApiToken {
  id: number;
  name: string;
  prefix: string;
  scope: 'delivery' | 'preview' | 'mcp' | 'mcp-read';
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  creator: string | null;
}

export interface Extension {
  name: string;
  title: string;
  version: string;
  description: string;
  author: string;
  enabled: boolean;
  error: string | null;
  settingsFields: FieldDef[];
  settings: Record<string, unknown>;
  /** Fehlen dem Benutzer die eigenen Rechte der Extension, bleiben ihre Einstellungen verborgen (`settings` ist leer) */
  settingsAllowed: boolean;
  contentTypes: { key: string; name: string }[];
  permissions: string[];
  events: string[];
  hasRoutes: boolean;
  /** Eigene Bereiche im Backend */
  modules: { key: string; label: string }[];
  /** Wie viele Inhalte Typen dieser Extension verwenden */
  usage: { elements: number; records: number };
  /** Regelmäßige Aufgaben mit letztem Lauf */
  tasks: { key: string; label: string; everyMinutes: number; lastRunAt: string | null; lastOk: boolean | null; lastError: string | null; running: boolean }[];
}

export interface Frontend {
  name: string;
  url: string;
}

/** Frameworks, für die es eine Frontend-Vorlage und ein Gerüst je Inhaltstyp gibt */
export type FrontendFramework = 'nuxt' | 'next' | 'react' | 'vue' | 'angular';
export const FRONTEND_FRAMEWORKS: { key: FrontendFramework; label: string }[] = [
  { key: 'nuxt', label: 'Nuxt' },
  { key: 'next', label: 'Next.js' },
  { key: 'react', label: 'React' },
  { key: 'vue', label: 'Vue' },
  { key: 'angular', label: 'Angular' },
];

export interface SiteSettings {
  name: string;
  frontends: Frontend[];
  /** Womit das Frontend gebaut ist – dafür entsteht das Gerüst eines Inhaltstyps */
  framework: FrontendFramework;
  deliveryPublic: boolean;
  corsOrigins: string[];
  includeNavigation: boolean;
  deliveryCacheSeconds: number;
  brandColor: string;
  /** Eigenes Logo/Favicon (Medien-ID); null = Elysium-CMS-Standard */
  logo: number | null;
  favicon: number | null;
  languages: Language[];
  languageFallback: boolean;
  robotsTxt: string;
}

export interface AuditEntry {
  id: number;
  action: string;
  entity: string;
  entityId: string;
  summary: string;
  ip: string | null;
  createdAt: string;
  user: string | null;
}

/** Eintrag einer Veröffentlichung – mit seinem heutigen Zustand */
export interface ReleaseItem {
  kind: 'page' | 'record';
  id: number;
  title: string;
  /** Seite: Adresse */
  path?: string;
  /** Datensatz: Schlüssel und Name des Typs */
  type?: string;
  typeName?: string;
  /** Was das Veröffentlichen bewirkt: geht online, wird aktualisiert, ändert nichts */
  change?: 'new' | 'changed' | 'none';
  /** Inzwischen gelöscht bzw. außerhalb des eigenen Seitenbereichs */
  missing?: boolean;
  hidden?: boolean;
}

/** Mehrere Seiten und Datensätze, die gemeinsam veröffentlicht werden */
export interface Release {
  id: number;
  name: string;
  note: string;
  status: 'open' | 'published';
  publishAt: string | null;
  scheduledBy: { id: number; name: string } | null;
  publishedAt: string | null;
  publishedBy: { id: number; name: string } | null;
  error: string;
  createdAt: string;
  items: ReleaseItem[];
}
