import type { FieldDef } from '../content/fields';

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
  [key: string]: unknown;
}

export interface PageRecord {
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
  createdBy: number | null;
  updatedBy: number | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  /** Zeitplan: online ab / bis (ISO), unabhängig vom Status */
  publishAt: string | null;
  unpublishAt: string | null;
  /** Nur an diese Umgebungen (Frontends) ausliefern, z. B. ['Staging']; leer = überall. Gilt auch für Unterseiten. */
  environments: string[];
  /** Version, die live ausgeliefert wird (null = noch nie veröffentlicht → Arbeitskopie) */
  liveVersionId: number | null;
  /** Arbeitskopie weicht von der Live-Version ab */
  contentChanged: boolean;
}

export interface PageTranslation {
  pageId: number;
  lang: string;
  title: string;
  slug: string;
  meta: PageMeta;
  status: PageStatus;
  updatedAt: string;
}

/** Darstellungs-Einstellungen eines Content-Elements (unabhängig vom Inhaltstyp). */
export interface ElementSettings {
  /** Sichtbar ab (ISO-Zeitpunkt) */
  visibleFrom?: string | null;
  /** Sichtbar bis (ISO-Zeitpunkt) */
  visibleUntil?: string | null;
  /** Nur in diesen Frontend-Umgebungen ausliefern (Namen aus den Einstellungen). Leer = überall. */
  environments?: string[];
  /** Nur in diesen Sprachen ausliefern (Sprachkürzel aus den Einstellungen). Leer = in allen. */
  languages?: string[];
  /** Sprungmarke / HTML-id im Frontend */
  anchor?: string;
  /** Globaler Block: Typ und Inhalt dieses Elements kommen von dort (siehe content/library.ts) */
  blockId?: number | null;
}

export interface ElementRecord {
  id: number;
  pageId: number;
  type: string;
  sorting: number;
  data: Record<string, unknown>;
  hidden: boolean;
  settings: ElementSettings;
  createdAt: string;
  updatedAt: string;
}

export interface MediaRecord {
  id: number;
  filename: string;
  originalName: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string;
  url: string;
  /** Fokuspunkt für Zuschnitte (0–1), null = Mitte */
  focusX: number | null;
  focusY: number | null;
  /** Ordner in der Medienverwaltung, null = oberste Ebene */
  folderId: number | null;
  createdAt: string;
}

export interface MediaFolder {
  id: number;
  /** null = oberste Ebene */
  parentId: number | null;
  name: string;
  /** Namen von der obersten Ebene bis zu diesem Ordner */
  path: string[];
  /** Dateien direkt in diesem Ordner */
  files: number;
}

export interface ContentTypeDef {
  key: string;
  name: string;
  description: string;
  icon: string;
  /** Gruppe für die Auswahl im Editor, z. B. „Text“, „Medien“ (leer = ohne Gruppe) */
  group: string;
  fields: FieldDef[];
  /** 'element' = Baustein für Seiten, 'record' = eigenständige Datensätze (News, Produkte …) */
  kind: 'element' | 'record';
  /** 'user' = im Backend angelegt, sonst Name der Extension */
  source: string;
  readOnly: boolean;
  /**
   * Nur Datensatz-Typen aus Extensions: `false` = erscheint nicht in der Liste „Datensätze“ (die Extension zeigt ihre
   * Einträge in ihrem eigenen Bereich). Bearbeiten, Papierkorb, Suche im Backend und MCP funktionieren weiter.
   */
  menu?: false;
  /**
   * Nur Datensatz-Typen aus Extensions: `'pages'` = geht nur über Seiten nach außen – als Verweis aus einem Element.
   * Die Delivery-API liefert solche Einträge nicht einzeln, nicht als Liste und nicht in der Suche.
   */
  delivery?: 'pages';
  createdAt?: string;
  updatedAt?: string;
}

export interface DeliveryLink {
  id: number;
  title: string;
  path: string;
}

export interface DeliveryAlternate {
  lang: string;
  path: string;
}

export interface DeliveryNavItem extends DeliveryLink {
  kind: PageKind;
  url?: string;
  newTab?: boolean;
  children: DeliveryNavItem[];
}

export interface DeliveryElement {
  id: number;
  type: string;
  anchor?: string;
  data: Record<string, unknown>;
}

export interface DeliveryPage {
  id: number;
  title: string;
  slug: string;
  path: string;
  kind: PageKind;
  status: PageStatus;
  meta: Record<string, unknown>;
  publishedAt: string | null;
  updatedAt: string;
  lang: string;
  alternates: DeliveryAlternate[];
  breadcrumbs: DeliveryLink[];
  children: DeliveryLink[];
  elements: DeliveryElement[];
  [key: string]: unknown;
}
