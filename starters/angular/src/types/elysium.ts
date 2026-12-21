// Erzeugt von Elysium CMS aus den Inhaltstypen – nicht von Hand ändern.
// Neu erzeugen: GET /api/delivery/types.ts (oder im Backend unter Inhaltstypen → „TypeScript-Typen“).

export interface ElysiumMedia {
  id: number;
  url: string;
  alt: string;
  mime: string;
  width: number | null;
  height: number | null;
  /** Fokuspunkt für Zuschnitte (0–1) */
  focus: { x: number; y: number };
  name: string;
}

export type ElysiumLink =
  | { type: 'page'; pageId: number; path: string; title: string; newTab: boolean }
  | { type: 'url'; url: string; newTab: boolean };

export interface ElysiumRichTextNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: ElysiumRichTextNode[];
}
export interface ElysiumRichText {
  type: 'doc';
  content?: ElysiumRichTextNode[];
}

// ---------------------------------------------------------------- Content-Elemente

/** Hero – Großer Einstieg mit Headline, Bild und Button. */
export interface HeroData {
  /** Headline */
  headline: string | null;
  /** Subline */
  subline: string | null;
  /** Bild */
  image: ElysiumMedia | null;
  /** Button-Text */
  ctaLabel: string | null;
  /** Button-Link */
  ctaLink: ElysiumLink | null;
}

/** Zwei Spalten – Zwei Spalten, in die du beliebige andere Elemente setzt. */
export interface ColumnsData {
  /** Linke Spalte */
  left: ElysiumBlock[];
  /** Rechte Spalte */
  right: ElysiumBlock[];
}

/** Call to Action – Auffälliger Block mit einer klaren Handlungsaufforderung. */
export interface CtaData {
  /** Titel */
  title: string | null;
  /** Text */
  text: string | null;
  /** Button-Text */
  buttonLabel: string | null;
  /** Link */
  link: ElysiumLink | null;
  /** Farbe */
  tone: "brand" | "light" | "dark" | null;
}

/** Galerie – Mehrere Bilder mit Bildunterschrift. */
export interface GalleryData {
  /** Überschrift */
  headline: string | null;
  /** Bilder */
  images: {
    _uid?: string;
    /** Bild */
    image: ElysiumMedia | null;
    /** Bildunterschrift */
    caption: string | null;
  }[];
}

/** FAQ – Fragen und Antworten als Akkordeon. */
export interface FaqData {
  /** Überschrift */
  headline: string | null;
  /** Fragen */
  items: {
    _uid?: string;
    /** Frage */
    question: string | null;
    /** Antwort */
    answer: string | null;
  }[];
}

/** Text – Fließtext mit optionaler Überschrift. */
export interface TextData {
  /** Überschrift */
  headline: string | null;
  /** Text */
  body: ElysiumRichText | null;
}

/** Text & Bild – Text neben einem Bild. */
export interface TextImageData {
  /** Überschrift */
  headline: string | null;
  /** Text */
  body: ElysiumRichText | null;
  /** Bild */
  image: ElysiumMedia | null;
  /** Bildposition */
  imagePosition: "left" | "right" | null;
}

/** Formular – Kontakt- oder Anfrageformular auf der Seite. Das Formular selbst legst du unter „Formulare“ an – dort stehen auch die Einsendungen. */
export interface FormularData {
  /** Überschrift */
  headline: string | null;
  /** Einleitung */
  text: ElysiumRichText | null;
  /** Formular – Formulare legst du unter „Formulare“ an. Ein Formular kann auf mehreren Seiten stehen. */
  form: ElysiumRecord<"formular-vorlage"> | null;
}

/** Schlüssel des Inhaltstyps → Form seiner Daten */
export interface ElysiumElementMap {
  hero: HeroData;
  columns: ColumnsData;
  cta: CtaData;
  gallery: GalleryData;
  faq: FaqData;
  text: TextData;
  "text-image": TextImageData;
  formular: FormularData;
}
export type ElysiumElementType = keyof ElysiumElementMap;

/** Ein Element einer Seite – `type` entscheidet, welche Form `data` hat */
export type ElysiumElement<K extends ElysiumElementType = ElysiumElementType> = {
  [T in K]: { id: number; type: T; anchor?: string; data: ElysiumElementMap[T] };
}[K];

/** Ein verschachteltes Element (Feldart „Elemente“, z. B. in Spalten) */
export type ElysiumBlock<K extends ElysiumElementType = ElysiumElementType> = {
  [T in K]: { id: string; type: T; data: ElysiumElementMap[T] };
}[K];

// ---------------------------------------------------------------- Datensätze (Sammlungen)

/** Formular – Ein Formular mit seinen Feldern – auf Seiten eingebunden mit dem Element „Formular“. */
export interface FormularVorlageRecordData {
  /** Name – So heißt das Formular in der Auswahl auf den Seiten und bei den Einsendungen. */
  name: string | null;
  /** Felder */
  fields: {
    _uid?: string;
    /** Bezeichnung */
    label: string | null;
    /** Art */
    type: "text" | "email" | "tel" | "textarea" | "checkbox" | null;
    /** Pflichtfeld */
    required: boolean | null;
  }[];
  /** Text des Knopfs */
  submitLabel: string | null;
  /** Meldung nach dem Absenden */
  success: string | null;
}

export interface ElysiumRecordMap {
  "formular-vorlage": FormularVorlageRecordData;
}
export type ElysiumRecordType = keyof ElysiumRecordMap;

export type ElysiumRecord<K extends ElysiumRecordType = ElysiumRecordType> = {
  [T in K]: { id: number; type: T; title: string; publishedAt: string | null; updatedAt?: string; data: ElysiumRecordMap[T]; partial?: boolean };
}[K];

export interface ElysiumRecordList<K extends ElysiumRecordType = ElysiumRecordType> {
  type: { key: K; name: string };
  total: number;
  limit: number;
  offset: number;
  items: ElysiumRecord<K>[];
}

// ---------------------------------------------------------------- Seiten & Navigation

export interface ElysiumPageLink {
  id: number;
  title: string;
  path: string;
}

export interface ElysiumNavItem extends ElysiumPageLink {
  kind: 'page' | 'link' | 'folder';
  url?: string;
  newTab?: boolean;
  children: ElysiumNavItem[];
}

export interface ElysiumPage {
  id: number;
  title: string;
  slug: string;
  path: string;
  lang: string;
  alternates: { lang: string; path: string }[];
  kind: 'page' | 'link' | 'folder';
  status: 'draft' | 'published';
  meta: {
    seoTitle: string;
    seoDescription: string;
    noIndex: boolean;
    ogImage: ElysiumMedia | null;
    navTitle: string;
    /** Nur bei Seiten der Art „Link“ */
    url?: string | null;
    newTab?: boolean;
  };
  publishedAt: string | null;
  updatedAt: string;
  breadcrumbs: ElysiumPageLink[];
  children: ElysiumPageLink[];
  elements: ElysiumElement[];
}

/** Antwort von GET /page/… */
export interface ElysiumPageResponse {
  site: {
    name: string;
    /** @deprecated Immer leer: Die Adressen der Websites stehen nicht in öffentlichen Antworten. Wird entfernt. */
    frontends: { name: string; url: string }[];
    languages: { code: string; name: string }[];
    defaultLanguage: string;
  };
  page: ElysiumPage;
  /** Nur, wenn „Navigation mitliefern“ eingeschaltet ist */
  navigation?: ElysiumNavItem[];
}

/** Antwort von GET /api/delivery/search */
export interface ElysiumSearchResponse {
  query: string;
  total: number;
  results: ({ title: string; snippet: string; score: number } & ({ kind: 'page'; id: number; path: string; lang: string } | { kind: 'record'; id: number; type: ElysiumRecordType }))[];
}
