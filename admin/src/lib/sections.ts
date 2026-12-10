/**
 * Bereiche, die mehrere Ansichten unter einem Menüpunkt bündeln. Die Navigation zeigt je Bereich einen Eintrag,
 * die Ansichten selbst zeigen oben die Reiter – so bleibt das Menü kurz, ohne dass etwas tiefer vergraben wird.
 */
export interface SectionTab {
  to: string;
  label: string;
  perm?: string;
  /** Punkt am Reiter, solange es Neues gibt (`update`: neue Version von Elysium CMS) */
  dot?: 'update';
  /** Zahl am Reiter, z. B. ungelesene Einträge (0 = keine Zahl) */
  count?: number;
}

export const SECTIONS = {
  /** Woraus Seiten gebaut werden – die Inhaltstypen sind der Baukasten und nur für die da, die ihn pflegen */
  kit: [
    { to: '/content-types', label: 'Inhaltstypen', perm: 'contentTypes.manage' },
    { to: '/library', label: 'Vorlagen', perm: 'pages.view' },
    { to: '/library?tab=blocks', label: 'Globale Blöcke', perm: 'pages.view' },
  ],
  users: [
    { to: '/users', label: 'Benutzer', perm: 'users.manage' },
    { to: '/roles', label: 'Rollen', perm: 'roles.manage' },
  ],
  settings: [
    { to: '/settings', label: 'Allgemein', perm: 'settings.manage' },
    { to: '/settings/mail', label: 'E-Mail', perm: 'settings.manage' },
    { to: '/ki', label: 'KI', perm: 'extensions.manage' },
    { to: '/api', label: 'API-Zugriff', perm: 'tokens.manage' },
    { to: '/extensions', label: 'Extensions', perm: 'extensions.manage' },
    { to: '/settings/update', label: 'Update', perm: 'settings.manage', dot: 'update' },
  ],
} satisfies Record<string, SectionTab[]>;
