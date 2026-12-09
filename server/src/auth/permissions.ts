export interface PermissionDef {
  key: string;
  label: string;
  group: string;
}

export const ALL = '*';

const CORE: PermissionDef[] = [
  { key: 'pages.view', label: 'Seiten ansehen', group: 'Inhalte' },
  { key: 'pages.create', label: 'Seiten anlegen', group: 'Inhalte' },
  { key: 'pages.edit', label: 'Seiten & Inhalte bearbeiten', group: 'Inhalte' },
  { key: 'pages.publish', label: 'Seiten veröffentlichen', group: 'Inhalte' },
  { key: 'pages.delete', label: 'Seiten löschen', group: 'Inhalte' },
  { key: 'records.edit', label: 'Datensätze anlegen, bearbeiten & löschen', group: 'Inhalte' },
  { key: 'records.publish', label: 'Datensätze veröffentlichen', group: 'Inhalte' },
  { key: 'contentTypes.manage', label: 'Inhaltstypen verwalten', group: 'Inhalte' },
  { key: 'redirects.manage', label: 'Weiterleitungen verwalten', group: 'Inhalte' },
  { key: 'stats.view', label: 'Statistiken ansehen', group: 'Inhalte' },
  { key: 'media.view', label: 'Medien ansehen', group: 'Medien' },
  { key: 'media.manage', label: 'Medien hochladen & löschen', group: 'Medien' },
  { key: 'users.manage', label: 'Benutzer verwalten', group: 'Verwaltung' },
  { key: 'roles.manage', label: 'Rollen verwalten', group: 'Verwaltung' },
  { key: 'tokens.manage', label: 'API-Tokens verwalten', group: 'Verwaltung' },
  { key: 'extensions.manage', label: 'Extensions verwalten', group: 'Verwaltung' },
  { key: 'settings.manage', label: 'Einstellungen ändern', group: 'Verwaltung' },
  { key: 'audit.view', label: 'Aktivitätsprotokoll ansehen', group: 'Verwaltung' },
];

export class PermissionRegistry {
  private readonly items = new Map<string, PermissionDef>();

  constructor() {
    for (const p of CORE) this.items.set(p.key, p);
  }

  register(def: PermissionDef) {
    this.items.set(def.key, def);
  }

  has(key: string) {
    return this.items.has(key);
  }

  list(): PermissionDef[] {
    return [...this.items.values()];
  }
}

export function grants(permissions: Iterable<string>, needed: string): boolean {
  for (const p of permissions) if (p === ALL || p === needed) return true;
  return false;
}
