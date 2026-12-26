/**
 * Öffentliche API für Extensions.
 *
 *   import { defineExtension } from '@elysium/server/extension';
 *
 *   export default defineExtension({
 *     name: 'my-extension',
 *     version: '1.0.0',
 *     setup(ctx) {
 *       ctx.on('page:afterPublish', ({ page }) => ctx.log.info(`${page.title} ist live`));
 *     },
 *   });
 *
 * Wichtig: `setup` läuft beim Serverstart für jede gefundene Extension – auch wenn sie
 * deaktiviert ist. Registriere dort nur Hooks, Routen und Typen; alles davon wird zur
 * Laufzeit nur ausgeführt, wenn die Extension im Backend aktiviert ist.
 */
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { FieldDef } from '../content/fields';
import type { DB } from '../db/connection';
import type { ContentTypeDef, DeliveryNavItem, DeliveryPage, ElementRecord, MediaFolder, MediaRecord, PageKind, PageRecord, PageTranslation } from '../core/types';
import type { RecordItem } from '../content/records';
import type { ElementSnapshot } from '../content/elements';
import type { MediaUse } from '../content/usage';
import type { MailLang } from '../mail/messages';

/** Absender für Zähler: IPv4 ganz, bei IPv6 das /64-Netz – oder mit `48` das größere Netz, das ein Anschluss oft insgesamt hat */
export { clientNetwork } from '../lib/net';
export type { FieldDef, ContentTypeDef, DeliveryNavItem, DeliveryPage, ElementRecord, ElementSnapshot, MailLang, MediaFolder, MediaRecord, MediaUse, PageRecord, PageTranslation, RecordItem };

export interface ExtensionEvents {
  'page:afterCreate': { page: PageRecord; userId: number | null };
  'page:afterUpdate': { page: PageRecord; userId: number | null };
  'page:afterPublish': { page: PageRecord; path: string; userId: number | null };
  'page:afterUnpublish': { page: PageRecord; path: string; userId: number | null };
  'page:afterMove': { page: PageRecord; userId: number | null };
  'page:afterDelete': { page: PageRecord; userId: number | null };
  'element:afterSave': { element: ElementRecord; userId: number | null };
  'element:afterDelete': { element: ElementRecord; userId: number | null };
  'media:afterUpload': { media: MediaRecord; userId: number | null };
}

export interface ExtensionTransforms {
  /** Wird auf jede ausgelieferte Seite angewendet, bevor sie als JSON rausgeht. */
  'delivery:page': { value: DeliveryPage; context: { preview: boolean } };
  /** Der Navigationsbaum (eigenständig abgerufen oder in eine Seite eingebettet). */
  'delivery:navigation': { value: DeliveryNavItem[]; context: { preview: boolean } };
  /**
   * Inhalt einer Exportdatei, bevor sie importiert wird (noch ungeprüft – jeder Wert kann fehlen oder falsch sein).
   * Gedacht, um Daten älterer Versionen der Extension in die heutige Form zu bringen. Was zurückkommt, wird danach
   * geprüft und gesäubert wie jede andere Datei.
   */
  'import:bundle': { value: Record<string, unknown>; context: { mode: 'replace' | 'merge' } };
}

/**
 * Vorher-Ereignisse: laufen, BEVOR etwas gespeichert, veröffentlicht oder gelöscht wird.
 *  - Ablehnen:  `throw ctx.reject('Bitte erst einen Alt-Text pflegen.')` – der Redakteur sieht die Meldung.
 *  - Verändern: bei „…:beforeSave“ die (geänderten) Daten zurückgeben; sie werden danach erneut geprüft.
 */
export interface ExtensionGuards {
  /**
   * Gesendete Daten eines Elements, noch ungeprüft – auch die seiner Übersetzungen und die globaler Blöcke. Hier lassen
   * sich Felder, die es nicht mehr gibt, in die heutigen übernehmen; die Prüfung danach ließe sie fallen.
   */
  'element:input': { payload: { type: string; data: Record<string, unknown> }; result: Record<string, unknown> | void };
  'element:beforeSave': { payload: { pageId: number; type: string; data: Record<string, unknown>; element: ElementRecord | null; userId: number | null }; result: Record<string, unknown> | void };
  'record:beforeSave': { payload: { type: string; data: Record<string, unknown>; record: RecordItem | null; userId: number | null }; result: Record<string, unknown> | void };
  'page:beforePublish': { payload: { page: PageRecord; userId: number | null }; result: void };
  'page:beforeDelete': { payload: { page: PageRecord; userId: number | null }; result: void };
  /** Bevor ein Datensatz in den Papierkorb kommt – z. B. ablehnen, solange Seiten ihn noch verwenden */
  'record:beforeDelete': { payload: { record: RecordItem; userId: number | null }; result: void };
  /** Bevor ein veröffentlichter Datensatz zurückgezogen wird */
  'record:beforeUnpublish': { payload: { record: RecordItem; userId: number | null }; result: void };
}

// ---------------------------------------------------------------- Eigene Bereiche im Backend

/** Wer das Modul gerade benutzt */
export interface ModuleUser {
  id: number;
  name: string;
  email: string;
  can(permission: string): boolean;
  /**
   * Darf der Benutzer in diesem Teil des Seitenbaums arbeiten? Berücksichtigt Seitenbereiche (Rollen, die auf
   * Teilbäume beschränkt sind). `null` steht für die oberste Ebene.
   */
  pageAllowed(pageId: number | null): boolean;
}

/** Bausteine einer Modul-Ansicht – das Backend stellt sie im eigenen Design dar, ganz ohne Frontend-Code. */
export type ModuleBlock =
  | { type: 'stats'; items: { label: string; value: string | number; hint?: string }[] }
  | { type: 'text'; text: string; tone?: 'info' | 'success' | 'warning' }
  | {
      type: 'table';
      title?: string;
      columns: { key: string; label: string }[];
      /**
       * Jede Zeile braucht eine eindeutige `id`; die übrigen Schlüssel passen zu `columns`. Mit `_to` (Pfad im
       * Backend, z. B. „/pages/12“) wird die erste Spalte der Zeile zum Link dorthin. Mit `_details` (Paare aus
       * Bezeichnung und Text, höchstens 40) lässt sich die Zeile anklicken: Ein Fenster zeigt die Einzelheiten – so
       * bleibt die Liste kurz, und Ausführliches oder Persönliches steht nicht für jeden sichtbar in der Tabelle.
       */
      rows: ({ id: string | number; _details?: { label: string; value: string }[] } & Record<string, unknown>)[];
      /**
       * Für Zeilen mit `_details`: Überschrift des Fensters und – optional – eine Aktion, die beim Öffnen läuft
       * (`actions[openAction]` mit `row = id`, z. B. „als gelesen merken“; ihre Meldung wird nicht angezeigt).
       */
      details?: { title: string; openAction?: string };
      /** Knöpfe pro Zeile – rufen `actions[action]` mit `row = id` auf */
      rowActions?: { action: string; label: string; danger?: boolean; confirm?: string }[];
      empty?: string;
      /**
       * Lange Listen seitenweise: `page` ist die gezeigte Seite (1 = erste), `pages` die Zahl der Seiten. Das Backend
       * zeigt darunter „Zurück“/„Weiter“ und fragt die Ansicht dann mit `listPage` (siehe ModuleContext) neu an.
       */
      paging?: { page: number; pages: number };
    }
  | { type: 'form'; title?: string; action: string; submitLabel?: string; fields: FieldDef[]; values?: Record<string, unknown> }
  | {
      type: 'actions';
      /**
       * Knöpfe: `action` löst `actions[action]` aus. Mit `to` statt `action` führt der Knopf in einen anderen Bereich
       * des Backends (Pfad wie „/records/news/new“) – z. B. „Neu anlegen“ für einen eigenen Datensatz-Typ.
       * `row` kommt bei der Aktion als `row` an – z. B. eine Kennung, damit ein Knopf nur für das gilt, was zu sehen war.
       */
      items: ({ action: string; label: string; primary?: boolean; danger?: boolean; confirm?: string; row?: string } | { to: string; label: string; primary?: boolean })[];
    };

/** Ein Reiter einer Modul-Ansicht */
export interface ModuleTab {
  /** Kleinbuchstaben, Ziffern, Bindestriche – steht in der Adresse (`?tab=<key>`), damit Links und Neuladen passen */
  key: string;
  label: string;
  blocks: ModuleBlock[];
  /** Zahl am Reiter, z. B. ungelesene Einträge (0 = keine) */
  badge?: number;
}

export interface ModuleView {
  title?: string;
  description?: string;
  /** Bausteine der Ansicht – mit `tabs` stehen sie über den Bausteinen des Reiters, auf jedem Reiter gleich */
  blocks?: ModuleBlock[];
  /** Reiter: Das Backend zeigt sie oben in der Ansicht, darunter die Bausteine des gewählten Reiters */
  tabs?: ModuleTab[];
  /** Reiter, der ohne Angabe in der Adresse offen ist (Standard: der erste) */
  tab?: string;
  /**
   * Ansicht alle n Sekunden (2–60) neu laden, solange sie offen ist – z. B. während im Hintergrund etwas läuft.
   * Getipptes in Formularen bleibt dabei erhalten.
   */
  refresh?: number;
}

export interface ModuleContext {
  user: ModuleUser;
}
/** Für die Ansicht eines Bereichs */
export interface ModuleViewContext extends ModuleContext {
  /** Seite einer langen Liste, die gerade offen ist (1 = erste; siehe `paging` an der Tabelle) */
  listPage: number;
}
export interface ModuleActionContext extends ModuleContext {
  /** Formularwerte – bereits gegen die Felder des Formulars geprüft */
  values: Record<string, unknown>;
  /** `id` der Tabellenzeile, wenn der Knopf in einer Zeile gedrückt wurde – oder `row` des Knopfs */
  row: string | null;
}

export interface BackendModule {
  /** Kleinbuchstaben, Ziffern, Bindestriche – Teil der Adresse /admin/ext/<extension>/<key> */
  key: string;
  /** Text des Menüpunkts */
  label: string;
  /** Name eines Phosphor-Icons ohne „Ph“, z. B. „Envelope“ */
  icon?: string;
  /**
   * Wer das Modul sehen darf (z. B. Rückgabe von `registerPermission`). Ohne: alle Angemeldeten. Mit einer Liste
   * genügt eines der Rechte – dann prüfen `view()` und die Aktionen selbst (`user.can(…)`), was jemand sehen und tun darf.
   */
  permission?: string | string[];
  /** KI-Funktion: Das Backend hebt Menüpunkt und Eingabe mit dem KI-Farbverlauf hervor */
  ai?: boolean;
  /** Variante 1 – Ansicht aus Bausteinen (Kennzahlen, Tabellen, Formulare, Knöpfe) */
  view?(ctx: ModuleViewContext): ModuleView | Promise<ModuleView>;
  /** Was die Knöpfe und Formulare der Ansicht auslösen. Rückgabe: Meldung für den Benutzer. */
  actions?: Record<string, (ctx: ModuleActionContext) => { message?: string } | void | Promise<{ message?: string } | void>>;
  /**
   * Variante 2 – eine komplett eigene Seite: Pfad unterhalb von /api/ext/<extension>/ (z. B. „/ui/index.html“,
   * ausgeliefert über `serveFiles` oder eine eigene Route). Sie wird im Backend eingebettet.
   */
  page?: string;
}

/**
 * Aktion im Seiten-Editor: ein Eintrag im Menü „Assistent“ der Seite oder am einzelnen Element – z. B. „Umschreiben“,
 * „Übersetzen“, „An Übersetzungsbüro schicken“. Nach der Aktion lädt der Editor die Seite neu.
 */
export interface EditorAction {
  /** Kleinbuchstaben, Ziffern, Bindestriche */
  key: string;
  /** Wo der Eintrag erscheint: an der Seite oder an jedem Element */
  target: 'page' | 'element';
  label: string;
  /** Kurze Erklärung unter der Bezeichnung */
  hint?: string;
  /** Name eines Phosphor-Icons ohne „Ph“ */
  icon?: string;
  /** Wer die Aktion sehen darf. Das Recht „Seiten bearbeiten“ und der Seitenbereich werden immer geprüft. */
  permission?: string;
  /** KI-Funktion: Das Backend hebt die Aktion mit dem KI-Farbverlauf hervor */
  ai?: boolean;
  /**
   * `'translate'`: Die Aktion übersetzt die Seite in die Sprache, deren Kürzel als `input` kommt (`input.options` nennt
   * die möglichen Sprachen). Das Backend bietet sie dann direkt in der Übersetzung an: mit `target: 'page'` als Knopf
   * über den Inhalten, mit `target: 'element'` im Menü des einzelnen Elements (dort statt im Menü „Assistent“).
   */
  purpose?: 'translate';
  /**
   * Eingabe vor dem Ausführen: Freitext oder – mit `options` – eine Auswahl. `options` darf eine Funktion sein
   * (z. B. die eingerichteten Sprachen); ist die Liste leer, wird die Aktion nicht angeboten.
   */
  input?: {
    label: string;
    placeholder?: string;
    required?: boolean;
    options?: { value: string; label: string }[] | (() => { value: string; label: string }[]);
  };
  run(ctx: EditorActionContext): { message?: string } | void | Promise<{ message?: string } | void>;
}

export interface EditorActionContext {
  user: ModuleUser;
  pageId: number;
  /** Nur bei `target: 'element'` */
  elementId: number | null;
  /** Eingabe des Benutzers (bei einer Auswahl der gewählte Wert); ohne Eingabe leer */
  input: string;
}

/** Bausteine, aus denen ein Dashboard-Widget bestehen darf (nur Anzeige: Kennzahlen, Text, Tabelle) */
export type WidgetBlock = Extract<ModuleBlock, { type: 'stats' | 'text' | 'table' }>;

/**
 * Widget für die Übersicht (Dashboard). Jeder Benutzer entscheidet selbst, ob und wo es dort steht – die Extension
 * bietet es nur an. Dargestellt wird es im Design des Backends.
 */
export interface DashboardWidget {
  /** Kleinbuchstaben, Ziffern, Bindestriche */
  key: string;
  title: string;
  /** Kurze Erklärung in der Auswahl „Widget hinzufügen“ */
  description?: string;
  /** Größe, mit der das Widget hinzugefügt wird: half = mittel (eine Reihe, Standard), full = groß (zwei Reihen). Der Benutzer kann sie ändern. */
  size?: 'half' | 'full';
  /** Wer das Widget sehen darf. Ohne: alle Angemeldeten. */
  permission?: string;
  view(ctx: ModuleContext): WidgetView | Promise<WidgetView>;
}
export interface WidgetView {
  blocks: WidgetBlock[];
  /** Link unten im Widget, z. B. zum eigenen Bereich der Extension („/ext/forms/einsendungen“) */
  link?: { label: string; to: string };
}

/** Regelmäßige Aufgabe – läuft nur, solange die Extension eingeschaltet ist. */
export interface ScheduledTask {
  key: string;
  label: string;
  /** Abstand in Minuten (mindestens 1) */
  everyMinutes: number;
  run(): void | Promise<void>;
}

/**
 * Inhalte lesen und schreiben – mit denselben Prüfungen wie das Backend (statt roh über `ctx.db`). Dazu gehören die
 * Vorher-Ereignisse anderer Extensions (`element:beforeSave`, `record:beforeSave`, `page:beforeDelete`) und die
 * Nachher-Ereignisse (`element:afterSave`, `page:afterCreate` …). Die eigenen Vorher- und Nachher-Handler der
 * schreibenden Extension laufen dabei nicht (sonst riefen sie sich endlos selbst auf). Weil diese Schnittstelle
 * synchron ist, kann sie auf Vorher-Handler, die erst später antworten (async), nicht warten – dann lehnt sie ab.
 */
export interface ContentApi {
  pages: {
    list(): PageRecord[];
    get(id: number): PageRecord | null;
    /** Öffentlicher Pfad, z. B. „/produkte/alpha“ */
    path(id: number): string | null;
    /**
     * Neue Seite als Entwurf anlegen (ans Ende der Ebene). Der Slug wird aus `slug` bzw. dem Titel gebildet und
     * bei Bedarf eindeutig gemacht („team“ → „team-2“).
     */
    create(
      input: { title: string; parentId?: number | null; slug?: string; kind?: PageKind; meta?: { seoTitle?: string; seoDescription?: string; navTitle?: string } },
      opts?: { userId?: number | null },
    ): PageRecord;
    /**
     * Titel und SEO-Angaben ändern. Achtung: Beides ist nicht versioniert und wirkt bei veröffentlichten Seiten
     * sofort öffentlich. In `meta` setzt ein Text die Angabe, `null` leert sie; fehlende oder leere bleiben unverändert.
     */
    update(
      id: number,
      input: { title?: string; meta?: { seoTitle?: string | null; seoDescription?: string | null; navTitle?: string | null } },
      opts?: { userId?: number | null },
    ): PageRecord;
    /**
     * Seite samt Unterseiten und Inhalten löschen – sie landet im Papierkorb und lässt sich dort (oder mit
     * `trash.restore(trashId)`) wiederherstellen. Achtung: Veröffentlichte Seiten verschwinden sofort von der Website.
     */
    delete(id: number, opts?: { userId?: number | null }): { removed: PageRecord[]; trashId: number };
  };
  elements: {
    forPage(pageId: number): ElementRecord[];
    /** Element anlegen (Standard: ans Ende der Seite). Die Daten werden wie im Backend gegen die Felder des Typs geprüft. */
    create(pageId: number, type: string, data: Record<string, unknown>, opts?: { userId?: number | null; index?: number }): ElementRecord;
    /** Daten eines Elements ersetzen (geprüft wie im Backend). Bei veröffentlichten Seiten ändert das nur den Arbeitsstand. */
    update(id: number, data: Record<string, unknown>, opts?: { userId?: number | null }): ElementRecord;
    delete(id: number, opts?: { userId?: number | null }): void;
    /** Vollständiger Stand eines Elements samt Übersetzungen – vor dem Löschen merken, um es später zurückzuholen */
    snapshot(id: number): ElementSnapshot;
    /** Ist die Seite gerade öffentlich erreichbar? (veröffentlicht, im Zeitfenster, alle übergeordneten Seiten ebenso – in mindestens einer Umgebung) */
    isPublic(pageId: number): boolean;
    /** Die Elemente einer Seite, wie sie veröffentlicht sind – ohne Änderungen, die noch niemand veröffentlicht hat */
    published(pageId: number): ElementRecord[];
    /** Gelöschtes Element aus seinem Stand zurückholen (frühere ID, frühere Stelle) */
    restore(snapshot: ElementSnapshot, opts?: { userId?: number | null }): ElementRecord;
    /** Element innerhalb seiner Seite an eine Position setzen (0 = ganz oben) */
    move(id: number, index: number, opts?: { userId?: number | null }): ElementRecord;
  };
  /** Inhaltstypen samt Feldern (Elemente und Datensatz-Typen, auch die anderer Extensions) */
  contentTypes: {
    list(): ContentTypeDef[];
    /**
     * Inhaltstyp anlegen, wie im Backend unter „Inhaltstypen“ (bleibt bestehen und ist dort bearbeitbar – anders als
     * `registerContentType`, das einen festen Typ der Extension anmeldet). Geprüft wie im Backend.
     */
    create(input: { key: string; name: string; description?: string; icon?: string; group?: string; kind?: 'element' | 'record'; fields: FieldDef[] }): ContentTypeDef;
    /** Im Backend angelegten Inhaltstyp löschen – nur, solange ihn nichts verwendet */
    delete(key: string): void;
  };
  /** Papierkorb: gelöschte Seiten und Datensätze zurückholen */
  trash: {
    /** `publish`: Dürfen veröffentlichte Inhalte wieder öffentlich werden? Sonst kommen sie als Entwurf zurück. */
    restore(trashId: number, opts?: { publish?: boolean }): { kind: 'page' | 'record'; id: number };
  };
  /** Datensätze – ideal als eigene Datenablage einer Extension (Typ mit `registerRecordType` anlegen) */
  records: {
    list(type: string): RecordItem[];
    get(id: number): RecordItem | null;
    create(type: string, data: Record<string, unknown>, opts?: { publish?: boolean; userId?: number | null }): RecordItem;
    update(id: number, data: Record<string, unknown>, opts?: { publish?: boolean; userId?: number | null }): RecordItem;
    publish(id: number, userId?: number | null): RecordItem;
    unpublish(id: number): RecordItem;
    /**
     * Der veröffentlichte Stand eines Datensatzes – ohne Änderungen, die noch niemand veröffentlicht hat. `null`, wenn
     * er nicht (mehr) veröffentlicht ist. (`get` liefert dagegen den Arbeitsstand.)
     */
    published(id: number): { id: number; type: string; data: Record<string, unknown>; publishedAt: string | null } | null;
    /** Löschen – der Datensatz landet im Papierkorb */
    delete(id: number, opts?: { userId?: number | null }): void;
  };
  media: {
    get(id: number): MediaRecord | null;
    /** Neueste zuerst; höchstens 200. `folder`: nur dieser Ordner, als Pfad („Team/Portraits“) */
    list(opts?: { kind?: 'image' | 'document' | 'video'; limit?: number; folder?: string }): MediaRecord[];
    /** Alle Ordner der Medienverwaltung, nach Pfad sortiert */
    folders(): MediaFolder[];
    /** Wo ist die Datei eingesetzt? Seiten (Arbeits- und veröffentlichter Stand), Datensätze, Logo/Favicon */
    usage(id: number): MediaUse[];
    /**
     * Datei in die Medienverwaltung legen. Der Dateityp wird wie beim Hochladen an den Bytes erkannt und geprüft.
     * `folder`: Zielordner als Pfad („Team/Portraits“) – fehlende Ordner werden angelegt.
     */
    upload(data: Buffer, name: string, opts?: { alt?: string; userId?: number | null; folder?: string }): MediaRecord;
    /** Datei endgültig löschen (auch wenn sie noch in Inhalten verwendet wird – dort bleibt das Feld dann leer) */
    delete(id: number): void;
  };
  /** Übersetzungen: Baum und Reihenfolge teilen sich alle Sprachen; übersetzt werden Titel, Slug, SEO-Angaben und Element-Inhalte */
  translations: {
    /** Eingerichtete Sprachen – die erste ist die Standardsprache (sie wird direkt an Seite und Elementen gepflegt) */
    languages(): { code: string; name: string }[];
    page(pageId: number, lang: string): PageTranslation | null;
    /** Übersetzte Inhalte der Elemente einer Seite: Element-ID → Daten */
    elements(pageId: number, lang: string): Record<number, Record<string, unknown>>;
    /** Elemente, deren Original geändert wurde, seit sie in diese Sprache übersetzt wurden (IDs) */
    outdated(pageId: number, lang: string): number[];
    /**
     * Titel, Adresse (Slug), Navigationstitel und SEO-Angaben einer Übersetzung speichern. Eine neue Übersetzung ist
     * ein Entwurf; ohne `slug` gilt der bisherige bzw. der der Standardsprache. Ist die Adresse in dieser Sprache
     * schon vergeben, wird die Übersetzung abgelehnt (Fehler) – dann ohne `slug` noch einmal speichern.
     */
    setPage(
      pageId: number,
      lang: string,
      input: { title: string; slug?: string; navTitle?: string; seoTitle?: string; seoDescription?: string },
      opts?: { userId?: number | null },
    ): PageTranslation;
    /** Übersetzten Inhalt eines Elements speichern – geprüft gegen die Felder seines Typs */
    setElement(elementId: number, lang: string, data: Record<string, unknown>, opts?: { userId?: number | null }): Record<string, unknown>;
  };
}

export interface ExtensionRouteHelpers {
  /** preHandler, der Anmeldung und Berechtigungen verlangt. */
  guard(...permissions: string[]): (req: FastifyRequest) => Promise<void>;
  /**
   * Darf der angemeldete Benutzer diese Seite sehen? Berücksichtigt Seitenbereiche (Rollen, die auf Teilbäume
   * beschränkt sind). Eigene Routen, die Seiten auflisten, sollten damit filtern.
   */
  pageAllowed(req: FastifyRequest, pageId: number): boolean;
  /**
   * Dürfte diese Anfrage veröffentlichte Inhalte lesen – wie bei der Delivery-API? Ist die Auslieferung öffentlich
   * (Einstellungen → Auslieferung), immer; sonst nur mit einem API-Token, den auch die Delivery-API annimmt
   * (Auslieferung, Vorschau oder Agent – dieselben Regeln), oder als Angemeldeter, der Seiten sehen darf. Für
   * öffentliche Routen, die nur auf öffentlichen Websites offen sein sollen.
   */
  deliveryAccess(req: FastifyRequest): boolean;
}

export interface ExtensionContentType {
  key: string;
  name: string;
  description?: string;
  icon?: string;
  /** Gruppe im Element-Dialog, z. B. „Text“ */
  group?: string;
  fields: FieldDef[];
  /**
   * Nur für `registerRecordType`: `false` = nicht in der Liste „Datensätze“ zeigen – für Datensätze, die die Extension
   * in ihrem eigenen Bereich verwaltet (sonst stünden sie an zwei Stellen). Bearbeiten (`/records/<typ>/<id>`, neu:
   * `/records/<typ>/new`), Verweis-Felder, Papierkorb, Suche im Backend, Delivery-API und MCP bleiben, wie sie sind.
   */
  menu?: boolean;
  /**
   * Nur für `registerRecordType`: `'pages'` = Einträge gehen nur über Seiten nach außen – als Verweis aus einem Element
   * (z. B. ein Formular, das eine Seite auswählt). Die Delivery-API liefert sie nicht einzeln
   * (`/api/delivery/records/<typ>/<id>`), nicht als Liste und nicht in der Suche. Ohne Angabe: wie alle Datensätze.
   */
  delivery?: 'pages';
}

/**
 * Mails über den im Backend eingerichteten Versand – im Layout der Mails von Elysium (Absätze, optional ein Knopf).
 * Höchstens 60 Mails je Stunde und Extension.
 */
export interface ExtensionMail {
  /** Eingerichtet und eingeschaltet (im Probelauf eines Updates nie) – nur dann etwas anbieten, das eine Mail verschickt */
  available(): boolean;
  /** Sprache für eine Adresse: die des Kontos mit dieser Adresse, sonst die Standardsprache der Website (falls es eine Mail-Sprache ist), sonst Englisch */
  lang(email: string): MailLang;
  /** Adresse einer Backend-Seite für Links in Mails, z. B. `adminUrl('/ext/forms/einsendungen')` – `null`, solange keine Adresse eingetragen ist */
  adminUrl(path: string): string | null;
  /**
   * Eine Mail senden – mehrere Empfänger (höchstens 10) bekommen dieselbe Mail. `text`: Leerzeilen trennen Absätze.
   * `replyTo`: genau eine Adresse. `link.url` nur mit http(s). Ungültige Angaben: `Error`; ausgeschaltet, nicht
   * eingerichtet, Probelauf, über dem Limit oder vom Mail-Server abgelehnt: `MailError` mit einer Meldung für Menschen.
   */
  send(m: { to: string | string[]; subject: string; text: string; replyTo?: string; lang?: MailLang; link?: { url: string; label: string } }): Promise<void>;
}

/**
 * Zugang zur KI, den eine Extension dem Kern anbietet (`provideModel`) – damit schreibt er z. B. Extensions nach
 * Beschreibung. Was mit der Antwort geschieht, entscheidet und prüft allein der Kern.
 */
export interface AiModel {
  /** Über welchen Zugang gefragt wird; `null`, wenn keiner eingerichtet ist */
  access(): { label: string } | null;
  /** Warum gerade kein Zugang da ist – mit dem, was zu tun ist */
  unavailable(): string;
  /** Fragt die KI; die Antwort folgt dem JSON-Schema. Fehler mit `forPeople: true` tragen eine Meldung für Menschen. */
  ask(input: { system: string; user: string; schema: Record<string, unknown> }): Promise<Record<string, unknown>>;
}

export interface ExtensionContext {
  readonly name: string;
  readonly db: DB;
  readonly log: FastifyBaseLogger;
  on<K extends keyof ExtensionEvents>(event: K, handler: (payload: ExtensionEvents[K]) => void | Promise<void>): void;
  transform<K extends keyof ExtensionTransforms>(
    event: K,
    handler: (
      value: ExtensionTransforms[K]['value'],
      context: ExtensionTransforms[K]['context'],
    ) => ExtensionTransforms[K]['value'] | Promise<ExtensionTransforms[K]['value']>,
  ): void;
  /**
   * Vorher-Ereignis: vor dem Speichern/Veröffentlichen/Löschen eingreifen (siehe ExtensionGuards).
   * Mit `throw ctx.reject('…')` ablehnen; bei „…:beforeSave“ lassen sich die Daten verändert zurückgeben.
   * Gilt auch, wenn andere Extensions über `ctx.content` schreiben (z. B. der KI-Assistent) – dort nur, wenn der
   * Handler sofort antwortet (nicht async); sonst wird dort nicht gespeichert.
   */
  before<K extends keyof ExtensionGuards>(
    event: K,
    handler: (payload: ExtensionGuards[K]['payload']) => ExtensionGuards[K]['result'] | Promise<ExtensionGuards[K]['result']>,
  ): void;
  /** Erzeugt den Fehler, mit dem ein Vorher-Ereignis oder eine Modul-Aktion ablehnt: `throw ctx.reject('Grund')`. */
  reject(message: string): Error;
  /**
   * Daten per POST an eine im Backend einstellbare Adresse schicken (Benachrichtigung, Webhook). Im Unterschied zu
   * `fetch` erreicht das im Produktivbetrieb keine internen Adressen des Servers und folgt keinen Weiterleitungen –
   * für Adressen, die jemand im Backend einträgt, immer das hier verwenden. Objekte werden als JSON gesendet.
   * Lehnt ab (Fehler), wenn die Adresse gesperrt oder nicht erreichbar ist.
   */
  post(url: string, body: unknown, options?: { headers?: Record<string, string>; timeoutMs?: number }): Promise<{ status: number }>;
  /**
   * Eine Seite von einer im Backend eingegebenen Adresse lesen. Wie `post` erreicht das im Produktivbetrieb keine
   * internen Adressen und folgt keinen Weiterleitungen (`location` nennt das Ziel). Gelesen werden höchstens 2 MB.
   */
  get(url: string, options?: { headers?: Record<string, string>; timeoutMs?: number }): Promise<{ status: number; type: string; location: string | null; body: string }>;
  /**
   * Anfrage mit Antwort an eine im Backend einstellbare Adresse – z. B. an die Schnittstelle eines Anbieters
   * (GET oder POST; Objekte gehen als JSON). Dieselben Sperren wie bei `post` und `get`, keine Weiterleitungen.
   * Zeitlimit bis 10 Minuten (Standard 30 s), gelesen werden höchstens `maxBytes` (Standard 2 MB, höchstens 10 MB).
   * `allowLoopback`: Auch im Produktivbetrieb Dienste auf diesem Rechner erreichen (z. B. ein lokales Sprachmodell) –
   * gilt nur, wenn die Adresse ausdrücklich so lautet („localhost“, 127.x.x.x oder [::1]); das übrige interne Netz bleibt gesperrt.
   * Lehnt ab (Fehler mit `code: 'EFORBIDDENTARGET'`), wenn die Adresse gesperrt ist – oder sich nicht auflösen lässt (dann zusätzlich `unresolvable: true`).
   */
  request(
    url: string,
    options?: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: unknown; timeoutMs?: number; maxBytes?: number; allowLoopback?: boolean },
  ): Promise<{ status: number; type: string; location: string | null; body: string }>;
  /** Mails senden (siehe ExtensionMail) */
  readonly mail: ExtensionMail;
  /** Inhaltstyp aus Code registrieren (im Backend schreibgeschützt). */
  registerContentType(def: ExtensionContentType): void;
  /**
   * Datensatz-Typ (Sammlung) aus Code registrieren – z. B. als eigene Datenablage. Erscheint unter „Datensätze“, außer
   * mit `menu: false`.
   */
  registerRecordType(def: ExtensionContentType): void;
  /** Eigener Bereich im Backend: Menüpunkt mit einer Ansicht aus Bausteinen oder einer eigenen Seite. */
  registerBackendModule(module: BackendModule): void;
  /** Widget für die Übersicht anbieten – ob es dort steht, entscheidet jeder Benutzer selbst. */
  registerDashboardWidget(widget: DashboardWidget): void;
  /** Aktion im Seiten-Editor anbieten – an der Seite oder am einzelnen Element. */
  registerEditorAction(action: EditorAction): void;
  /** Regelmäßige Aufgabe einrichten (läuft nur, solange die Extension eingeschaltet ist). */
  schedule(task: ScheduledTask): void;
  /**
   * Dateien eines Unterordners der Extension ausliefern: `serveFiles('ui')` macht extensions/<name>/ui/…
   * unter /api/ext/<name>/ui/… abrufbar (nur für Angemeldete) – z. B. für eine eigene Backend-Seite.
   */
  serveFiles(folder: string): void;
  /** Inhalte lesen und schreiben (Seiten, Elemente, Datensätze, Medien). */
  readonly content: ContentApi;
  /** Dem Kern einen Zugang zur KI anbieten (genutzt wird der erste einer eingeschalteten Extension). */
  provideModel(model: AiModel): void;
  /** Eigene Berechtigung; der Schlüssel wird zu `ext.<name>.<key>`. Gibt den vollen Schlüssel zurück. */
  registerPermission(key: string, label: string): string;
  /** Routen unter `/api/ext/<name>/…` registrieren. */
  routes(plugin: (app: FastifyInstance, helpers: ExtensionRouteHelpers) => void | Promise<void>): void;
  /** Aktuelle, im Backend gepflegte Einstellungen dieser Extension. */
  settings<T = Record<string, unknown>>(): T;
}

export interface ExtensionDefinition {
  /** Kleinbuchstaben, Ziffern, Bindestriche. */
  name: string;
  version: string;
  title?: string;
  description?: string;
  author?: string;
  /** Einstellungsfelder, die das Backend automatisch als Formular anzeigt. */
  settings?: FieldDef[];
  setup(ctx: ExtensionContext): void | Promise<void>;
}

export function defineExtension(def: ExtensionDefinition): ExtensionDefinition {
  return def;
}
