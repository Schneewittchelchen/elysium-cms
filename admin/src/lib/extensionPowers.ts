/** Was eine Extension kann – vom Server am Code abgelesen (server/src/extensions/inspect.ts), hier in Worten für die Freigabe */
export interface Power {
  kind: string;
  names: string[];
  attention: boolean;
}

const TEXTS: Record<string, string> = {
  'element-type': 'Bringt neue Elemente für Seiten mit',
  'record-type': 'Legt eine eigene Sammlung von Datensätzen an',
  module: 'Bekommt einen eigenen Bereich im Menü',
  'open-area': 'Steht allen offen, die angemeldet sind – ohne eigenes Recht',
  widget: 'Bietet einen Kasten für die Übersicht an',
  'editor-action': 'Bietet eine Aktion im Seiten-Editor an',
  permission: 'Bringt eigene Rechte für Rollen mit',
  settings: 'Hat eigene Einstellungen',
  secrets: 'Fragt nach geheimen Angaben, z. B. einem Schlüssel',
  event: 'Reagiert, wenn im Backend etwas passiert',
  guard: 'Kann Speichern, Veröffentlichen oder Löschen verhindern oder verändern',
  transform: 'Verändert, was die Website ausgeliefert bekommt',
  schedule: 'Tut regelmäßig von selbst etwas',
  'route-public': 'Ist aus dem Internet ohne Anmeldung erreichbar',
  'route-login': 'Hat Adressen für alle, die angemeldet sind',
  'route-permission': 'Hat Adressen, die ein Recht verlangen',
  mail: 'Verschickt E-Mails',
  network: 'Schickt oder holt Daten über das Internet',
  'pages-write': 'Legt Seiten an oder ändert sie – Titel wirken sofort auf der Website',
  'pages-delete': 'Löscht Seiten (sie landen im Papierkorb)',
  'elements-write': 'Ändert Inhalte auf Seiten (als Entwurf)',
  'elements-delete': 'Löscht Inhalte von Seiten',
  'types-write': 'Legt Inhaltstypen an oder löscht sie',
  'trash-restore': 'Holt Gelöschtes aus dem Papierkorb zurück',
  'records-write': 'Legt Datensätze an oder ändert sie',
  'records-publish': 'Veröffentlicht Datensätze oder zieht sie zurück',
  'records-delete': 'Löscht Datensätze (sie landen im Papierkorb)',
  'media-write': 'Legt Dateien in der Medienverwaltung ab',
  'media-delete': 'Löscht Dateien endgültig',
  'translations-write': 'Ändert Übersetzungen – Titel und Adressen veröffentlichter wirken sofort auf der Website',
  'content-read': 'Liest Inhalte (Seiten, Datensätze, Medien)',
};
const EVENTS: Record<string, string> = {
  'page:afterCreate': 'Seite angelegt',
  'page:afterUpdate': 'Seite geändert',
  'page:afterPublish': 'Seite veröffentlicht',
  'page:afterUnpublish': 'Seite zurückgezogen',
  'page:afterMove': 'Seite verschoben',
  'page:afterDelete': 'Seite gelöscht',
  'element:afterSave': 'Inhalt gespeichert',
  'element:afterDelete': 'Inhalt gelöscht',
  'media:afterUpload': 'Datei hochgeladen',
  'element:beforeSave': 'vor dem Speichern eines Inhalts',
  'record:beforeSave': 'vor dem Speichern eines Datensatzes',
  'page:beforePublish': 'vor dem Veröffentlichen einer Seite',
  'page:beforeDelete': 'vor dem Löschen einer Seite',
  'record:beforeDelete': 'vor dem Löschen eines Datensatzes',
  'record:beforeUnpublish': 'vor dem Zurückziehen eines Datensatzes',
  'delivery:page': 'Seiten',
  'delivery:navigation': 'Navigation',
};
const ANY_TARGET = 'auch an Adressen, die erst später feststehen';

/** Auffälliges zuerst. Unbekanntes wird nie verschwiegen, sondern mit seinem Schlüssel gezeigt. */
export function describePowers(powers: Power[]): { kind: string; text: string; detail: string; attention: boolean }[] {
  return [...powers]
    .sort((a, b) => Number(b.attention) - Number(a.attention))
    .map((p) => ({
      kind: p.kind,
      text: TEXTS[p.kind] ?? p.kind,
      detail: p.names.map((n) => (p.kind === 'network' && n === '*' ? ANY_TARGET : (Object.hasOwn(EVENTS, n) && ['event', 'guard', 'transform'].includes(p.kind) ? EVENTS[n] : n))).join(', '),
      attention: p.attention || !TEXTS[p.kind],
    }));
}
