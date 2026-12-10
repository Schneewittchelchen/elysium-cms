import { reactive } from 'vue';
import { http } from './api';
import { can, session } from './session';
import { pageStore } from './stores';
import { visualTreeHidden } from './visual';

/**
 * Führungen durch die Oberfläche: kurze Rundgänge, die an Ort und Stelle zeigen, was wofür da ist. Angeboten werden
 * sie beim ersten Besuch eines Bereichs (TourOffer) und neuen Benutzern auf der Übersicht; unter „Mein Konto“ lässt sich
 * jede jederzeit ansehen. Gezeigt werden sie von TourHost.
 *
 * Ein Schritt hängt an einem Element mit `data-tour="…"`. Fehlt es (kein Recht, noch keine Inhalte), entfällt der
 * Schritt. Was jemand schon gesehen hat, merkt sich der Server je Benutzer.
 */
export interface TourStep {
  /** Wert von `data-tour` am Element, das hervorgehoben wird; ohne: Karte in der Mitte */
  target?: string;
  title: string;
  text: string;
  /**
   * Ab diesem Schritt spielt die Führung in dieser Ansicht (bekommt die aktuelle Adresse, darf sie zurückgeben, wenn
   * sie schon passt). `null`: geht nicht – die Schritte bis zum nächsten `to` entfallen. `undefined`: lässt sich noch
   * nicht sagen, weil die Ansicht erst lädt – gleich noch einmal fragen.
   */
  to?: (path: string) => string | null | undefined;
  /** Nur zeigen, wenn das zutrifft (z. B. ein Recht) */
  when?: () => boolean;
}

export interface TourDef {
  id: string;
  /** Name in Listen und im Angebot („Führung durch …“) */
  name: string;
  /** Ein Satz: was die Führung zeigt */
  about: string;
  /** Wer dieses Recht nicht hat, bekommt die Führung nicht */
  perm?: string;
  /** Wo die Führung beginnt, wenn man gerade woanders ist */
  start: string;
  /** In diesen Ansichten wird sie angeboten */
  match: (path: string) => boolean;
  steps: TourStep[];
}

/** Die erste Seite im Baum, die man öffnen kann (für Schritte, die eine geöffnete Seite brauchen) */
const firstPage = (base: string) => {
  if (!pageStore.loaded) return undefined;
  const page = pageStore.pages.find((p) => p.kind === 'page');
  return page ? `${base}/${page.id}` : null;
};
/** Bleibt bei der geöffneten Seite, sonst die erste – Ordner und Links zählen nicht: Sie haben keine Inhalte */
const opened = (base: string) => (path: string) => {
  const id = new RegExp(`^${base}/(\\d+)$`).exec(path)?.[1];
  if (!id) return firstPage(base);
  const page = pageStore.pages.find((p) => p.id === Number(id));
  return !page || page.kind === 'page' ? path : firstPage(base);
};

export const TOURS: TourDef[] = [
  {
    id: 'overview',
    name: 'Ein erster Rundgang',
    about: 'Zeigt dir in einer Minute, wo du was findest.',
    start: '/',
    match: (p) => p === '/',
    steps: [
      {
        title: 'Willkommen',
        text: 'Schön, dass du da bist. In einer Minute zeigen wir dir, wo du was findest. Du kannst jederzeit aufhören und den Rundgang später unter „Mein Konto“ noch einmal ansehen.',
      },
      {
        target: 'nav:/pages',
        title: 'Seiten',
        text: 'Hier liegen alle Seiten deiner Website, geordnet wie im Menü. Du legst Seiten an, füllst sie mit Inhalten und veröffentlichst sie.',
      },
      {
        target: 'nav:/visual',
        title: 'Visuell bearbeiten',
        text: 'Deine Website, wie Besucher sie sehen – zum Anklicken und direkten Bearbeiten. Du tippst im Text und siehst sofort, wie es aussieht.',
      },
      {
        target: 'nav:/records',
        title: 'Datensätze',
        text: 'Hier pflegst du Einträge, die sich wiederholen, zum Beispiel News, Produkte oder Teammitglieder.',
      },
      {
        target: 'nav:/content-types',
        when: () => can('contentTypes.manage'),
        title: 'Bausteine',
        text: 'Vorlagen zum Wiederverwenden und Blöcke, die auf mehreren Seiten stehen. Hier ist auch festgelegt, welche Elemente es für Seiten gibt.',
      },
      {
        target: 'nav:/content-types',
        when: () => !can('contentTypes.manage'),
        title: 'Bausteine',
        text: 'Vorlagen zum Wiederverwenden und Blöcke, die auf mehreren Seiten stehen. Einen solchen Block änderst du an einer Stelle, und er ist überall aktuell.',
      },
      {
        target: 'nav:/media',
        title: 'Medien',
        text: 'Deine Bilder, PDFs und Videos. Einmal hochgeladen, kannst du sie auf jeder Seite verwenden.',
      },
      {
        target: 'nav-search',
        title: 'Suchen',
        text: 'Tipp ein, was du suchst. Die Suche bringt dich direkt zu einer Seite oder in einen Bereich.',
      },
      {
        target: 'nav:/docs',
        title: 'Dokumentation',
        text: 'Wenn du einmal nicht weiterweißt: Hier steht Schritt für Schritt, wie etwas geht.',
      },
      {
        target: 'nav-profile',
        title: 'Dein Konto',
        text: 'Hier änderst du Name, Passwort, Sprache und helles oder dunkles Design. Unter „Mein Konto“ findest du auch alle Führungen wieder. Das war der Rundgang – viel Freude mit deiner Website!',
      },
    ],
  },
  {
    id: 'pages',
    name: 'Seiten',
    about: 'Seitenbaum, neue Seiten, Inhalte bearbeiten und veröffentlichen.',
    perm: 'pages.view',
    start: '/pages',
    match: (p) => /^\/pages(\/|$)/.test(p),
    steps: [
      {
        target: 'page-tree',
        title: 'Der Seitenbaum',
        text: 'Das sind alle Seiten deiner Website. Unterseiten stehen eingerückt unter ihrer Oberseite. Möchtest du eine Seite verschieben, zieh sie einfach an die neue Stelle.',
      },
      {
        target: 'page-new',
        when: () => can('pages.create'),
        title: 'Neue Seite',
        text: 'Hier legst du eine neue Seite an. Du gibst nur den Titel ein, die Adresse entsteht daraus von selbst.',
      },
      {
        target: 'page-legend',
        title: 'Live, geändert, Entwurf',
        text: 'Die Farbe zeigt den Stand: „Live“ ist öffentlich. „Geändert“ ist öffentlich, hat aber neue Änderungen, die noch niemand sieht. Ein „Entwurf“ ist noch nicht öffentlich.',
      },
      {
        target: 'page-tabs',
        to: opened('/pages'),
        title: 'Eine Seite bearbeiten',
        text: 'Unter „Inhalte“ stehen die Elemente der Seite. „Eigenschaften“ enthält Titel und Adresse, „SEO“ die Angaben für Suchmaschinen und „Versionen“ frühere Fassungen.',
      },
      {
        target: 'page-content',
        title: 'Inhalte',
        text: 'Eine Seite besteht aus Elementen, zum Beispiel Text, Bild oder Teaser. Du fügst sie hinzu, klappst sie zum Bearbeiten auf und ziehst sie in die gewünschte Reihenfolge.',
      },
      {
        target: 'page-status',
        when: () => can('pages.publish'),
        title: 'Veröffentlichen',
        text: 'Hier siehst du, ob die Seite öffentlich ist. Gespeicherte Änderungen bleiben unsichtbar, bis du sie veröffentlichst – der Knopf dafür erscheint an dieser Stelle.',
      },
      {
        target: 'page-status',
        when: () => !can('pages.publish'),
        title: 'Stand der Seite',
        text: 'Hier siehst du, ob die Seite öffentlich ist. Gespeicherte Änderungen bleiben unsichtbar, bis sie jemand veröffentlicht.',
      },
      {
        target: 'page-view',
        // Ohne verbundene Website gibt es hier nichts zum Ansehen
        when: () => session.frontends.length > 0,
        title: 'Ansehen',
        text: 'Hier öffnest du die Seite auf deiner Website.',
      },
      {
        target: 'page-visual',
        title: 'Visuell bearbeiten',
        text: 'Lieber direkt auf der Website arbeiten? Hier siehst du die Seite, wie Besucher sie sehen, und änderst Texte und Bilder an Ort und Stelle.',
      },
    ],
  },
  {
    id: 'visual',
    name: 'Visuell bearbeiten',
    about: 'Texte und Bilder direkt auf der Website ändern.',
    perm: 'pages.view',
    start: '/visual',
    match: (p) => /^\/visual(\/|$)/.test(p),
    steps: [
      {
        target: 'page-tree',
        title: 'Seite wählen',
        text: 'Wähle links die Seite, die du bearbeiten möchtest.',
      },
      {
        target: 'visual-preview',
        to: opened('/visual'),
        when: () => session.frontends.length > 0,
        title: 'Deine Website',
        text: 'Die Seite erscheint so, wie deine Website sie zeigt. Klick in einen Text und tippe – die Änderung siehst du sofort.',
      },
      {
        target: 'visual-preview',
        to: opened('/visual'),
        when: () => session.frontends.length === 0,
        title: 'Die Seite, wie Besucher sie sehen',
        text: 'Klick in einen Text und tippe – die Änderung siehst du sofort. Solange keine eigene Website verbunden ist, erscheint die Seite in einer Demo-Ansicht.',
      },
      {
        target: 'visual-preview',
        to: opened('/visual'),
        title: 'Elemente einfügen und ändern',
        text: 'Zwischen den Elementen erscheint eine Leiste, mit der du neue einfügst. Ein Klick auf ein Bild tauscht das Bild, ein Klick auf einen Button ändert sein Ziel.',
      },
      {
        target: 'visual-tree-toggle',
        when: () => !visualTreeHidden.value,
        title: 'Mehr Platz',
        text: 'Brauchst du mehr Platz? Hier blendest du den Seitenbaum aus, und die Website bekommt die ganze Breite.',
      },
      {
        target: 'visual-page',
        title: 'Zur Seite',
        text: 'Titel, Adresse und die Angaben für Suchmaschinen bearbeitest du im Bereich „Seiten“. Dieser Knopf bringt dich dorthin.',
      },
      {
        target: 'page-status',
        when: () => can('pages.edit'),
        title: 'Veröffentlichen',
        text: 'Sobald du etwas änderst, erscheint unten eine Leiste zum Speichern. Öffentlich wird die Änderung erst, wenn du sie veröffentlichst.',
      },
    ],
  },
  {
    id: 'kit',
    name: 'Bausteine',
    about: 'Inhaltstypen, Vorlagen und wie du einen eigenen Typ anlegst.',
    perm: 'contentTypes.manage',
    start: '/content-types',
    match: (p) => /^\/(content-types|library)(\/|$)/.test(p),
    steps: [
      {
        target: 'section-tabs',
        to: (p) => (/^\/(content-types|library)$/.test(p) ? p : '/content-types'),
        title: 'Drei Arten von Bausteinen',
        text: 'Inhaltstypen bestimmen, welche Felder ein Element hat. Vorlagen sind fertige Elemente oder Seiten zum Wiederverwenden. Globale Blöcke stehen auf mehreren Seiten und werden an einer Stelle gepflegt.',
      },
      {
        target: 'ct-list',
        to: () => '/content-types',
        title: 'Inhaltstypen',
        text: 'Jede Karte ist ein Typ, zum Beispiel „Text“ oder „Hero“. Ein Klick öffnet seine Felder.',
      },
      {
        target: 'ct-new',
        when: () => can('contentTypes.manage'),
        title: 'Neuer Typ',
        text: 'Legt einen eigenen Inhaltstyp an. Die nächsten Schritte zeigen, wie das geht.',
      },
      {
        target: 'ct-kind',
        to: () => '/content-types/new',
        when: () => can('contentTypes.manage'),
        title: 'Element oder Datensatz',
        text: 'Ein Element ist ein Baustein auf Seiten. Ein Datensatz ist ein eigenständiger Eintrag, zum Beispiel eine News.',
      },
      {
        target: 'ct-name',
        when: () => can('contentTypes.manage'),
        title: 'Name und Schlüssel',
        text: 'Der Name steht später in der Auswahl für Redakteure. Der Schlüssel entsteht daraus von selbst und lässt sich nach dem Speichern nicht mehr ändern.',
      },
      {
        target: 'ct-fields',
        when: () => can('contentTypes.manage'),
        title: 'Felder',
        text: 'Hier legst du fest, was Redakteure ausfüllen: Überschrift, Text, Bild, Link und mehr.',
      },
      {
        target: 'ct-preview',
        when: () => can('contentTypes.manage'),
        title: 'Vorschau',
        text: 'So sieht das Formular für Redakteure aus. Es ändert sich mit jedem Feld, das du anlegst.',
      },
      {
        target: 'ct-save',
        when: () => can('contentTypes.manage'),
        title: 'Speichern',
        text: 'Nach dem Speichern kannst du den Typ verwenden: ein Element beim Hinzufügen auf einer Seite, einen Datensatz als eigene Sammlung. Probier es gleich aus – die Führung ist hier zu Ende.',
      },
    ],
  },
  {
    id: 'records',
    name: 'Datensätze',
    about: 'Sammlungen wie News oder Produkte und ihre Einträge.',
    perm: 'pages.view',
    start: '/records',
    match: (p) => /^\/records(\/|$)/.test(p),
    steps: [
      {
        target: 'records-types',
        title: 'Sammlungen',
        text: 'Jede Sammlung enthält gleichartige Einträge, zum Beispiel News, Produkte oder Teammitglieder. Die Zahl zeigt, wie viele es sind.',
      },
      {
        target: 'records-add-type',
        when: () => can('contentTypes.manage'),
        title: 'Sammlung anlegen',
        text: 'Eine neue Sammlung ist ein Inhaltstyp der Art „Datensatz“. Du legst fest, welche Felder ihre Einträge haben.',
      },
      {
        target: 'records-new',
        when: () => can('records.edit'),
        title: 'Neuer Eintrag',
        text: 'Hier legst du einen neuen Eintrag an. Wie eine Seite ist er erst öffentlich, wenn du ihn veröffentlichst.',
      },
    ],
  },
  {
    id: 'media',
    name: 'Medien',
    about: 'Dateien hochladen, ordnen und wiederfinden.',
    perm: 'media.view',
    start: '/media',
    match: (p) => /^\/media(\/|$)/.test(p),
    steps: [
      {
        target: 'media-upload',
        when: () => can('media.manage'),
        title: 'Hochladen',
        text: 'Hier lädst du Bilder, PDFs und Videos hoch. Du kannst Dateien auch einfach in dieses Fenster ziehen.',
      },
      {
        target: 'media-folder-new',
        when: () => can('media.manage'),
        title: 'Ordner',
        text: 'Mit Ordnern behältst du den Überblick, wenn es mehr Dateien werden.',
      },
      {
        target: 'media-filter',
        title: 'Filtern und suchen',
        text: 'Suchst du etwas Bestimmtes? Zeig nur Bilder oder nur Dokumente an, oder such nach dem Namen einer Datei.',
      },
      {
        target: 'media-grid',
        title: 'Datei öffnen',
        text: 'Ein Klick auf eine Datei öffnet ihre Angaben. Bei Bildern trägst du dort zum Beispiel den Alt-Text ein – die Beschreibung für Menschen, die das Bild nicht sehen können.',
      },
    ],
  },
  {
    id: 'users',
    name: 'Benutzer',
    about: 'Wer Zugang hat und was er darf.',
    perm: 'users.manage',
    start: '/users',
    match: (p) => /^\/(users|roles)(\/|$)/.test(p),
    steps: [
      {
        target: 'section-tabs',
        to: (p) => (/^\/(users|roles)$/.test(p) ? p : '/users'),
        // Die Reiter gibt es nur, wenn man beides sehen darf
        when: () => can('roles.manage'),
        title: 'Benutzer und Rollen',
        text: 'Benutzer sind die Menschen mit Zugang. Rollen legen fest, was sie dürfen.',
      },
      {
        target: 'users-new',
        to: () => '/users',
        when: () => session.mail,
        title: 'Benutzer anlegen',
        text: 'Du gibst Name, E-Mail-Adresse und Rolle an. Die Person bekommt eine Einladung per E-Mail und legt ihr Passwort selbst fest.',
      },
      {
        target: 'users-new',
        to: () => '/users',
        when: () => !session.mail,
        title: 'Benutzer anlegen',
        text: 'Du gibst Name, E-Mail-Adresse, Rolle und ein erstes Passwort an. Ist der Mail-Versand eingerichtet, geht stattdessen eine Einladung per E-Mail hinaus.',
      },
      {
        target: 'users-list',
        title: 'Zugang verwalten',
        text: 'Über die Punkte am Ende einer Zeile bearbeitest du ein Konto, entsperrst es oder löschst es.',
      },
    ],
  },
];

// ---------------------------------------------------------------- Zustand

export const tourState = reactive({
  /** Die laufende Führung */
  active: null as TourDef | null,
  /** Ihre Schritte (ohne die, deren Bedingung nicht zutrifft) */
  steps: [] as TourStep[],
  index: 0,
});

const mine = () => session.user?.tours ?? { offers: false, seen: [] };
const allowed = (t: TourDef) => !t.perm || can(t.perm);

/** Führungen, die diese Person machen kann */
export const availableTours = () => TOURS.filter(allowed);
export const tourSeen = (id: string) => mine().seen.includes(id);
export const toursOffered = () => mine().offers;

/** Die Führung, die in dieser Ansicht noch anzubieten ist (die Übersicht bietet ihre selbst an) */
export function offerFor(path: string): TourDef | null {
  if (!toursOffered() || tourState.active) return null;
  return TOURS.find((t) => t.id !== 'overview' && allowed(t) && t.match(path) && !tourSeen(t.id)) ?? null;
}

/**
 * Speichern, eins nach dem anderen. Übernommen wird nur die Antwort auf die letzte Änderung – eine ältere Antwort
 * würde sonst zurückdrehen, was hier inzwischen schon weiter ist.
 */
let queue: Promise<void> = Promise.resolve();
let waiting = 0;
function save(body: { seen?: string; offers?: boolean }) {
  waiting++;
  queue = queue.then(async () => {
    const res = await http.put<{ tours: { offers: boolean; seen: string[] } }>('/api/auth/tours', body).catch(() => null);
    waiting--;
    if (res && session.user && waiting === 0) session.user.tours = res.tours;
  });
}

/** Diese Führung nicht mehr anbieten (gesehen oder abgelehnt) – starten lässt sie sich weiterhin */
export function markTourSeen(id: string) {
  if (!session.user || tourSeen(id)) return;
  // Gleich vormerken: Das Angebot verschwindet sofort, auch wenn der Server einen Moment braucht
  session.user.tours = { ...mine(), seen: [...mine().seen, id] };
  save({ seen: id });
}

export function setToursOffered(offers: boolean) {
  if (!session.user) return;
  session.user.tours = { ...mine(), offers };
  save({ offers });
}

export function startTour(id: string) {
  const def = TOURS.find((t) => t.id === id);
  if (!def || !allowed(def)) return;
  tourState.steps = def.steps.filter((s) => !s.when || s.when());
  tourState.index = 0;
  tourState.active = def;
}

/** Führung beenden. `seen: false`, wenn sie gar nicht gezeigt werden konnte – dann wird sie weiter angeboten. */
export function endTour(seen = true) {
  const def = tourState.active;
  tourState.active = null;
  if (def && seen) markTourSeen(def.id);
}
