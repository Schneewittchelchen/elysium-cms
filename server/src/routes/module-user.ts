import { grants } from '../auth/permissions';
import { loadAuthUser, type AuthContext } from '../auth/session';
import type { AppContext } from '../core/context';
import type { ModuleUser } from '../extensions/sdk';

/** So lange gilt der Stand vom Anfang der Anfrage – danach zählen die heutigen Rechte */
const FRESH_MS = 1000;

/**
 * Der Benutzer, wie ihn Bereiche, Widgets und Aktionen von Extensions bekommen. Manche Aktionen arbeiten im Hintergrund
 * weiter (z. B. Aufträge an die KI): Wird das Konto währenddessen gesperrt oder verliert es Rechte, sagen `can` und
 * `pageAllowed` ab dann Nein. Neu hinzugekommene Rechte gelten erst für die nächste Anfrage.
 */
export function moduleUser(ctx: AppContext, auth: AuthContext): ModuleUser {
  let current: AuthContext['user'] | null = auth.user;
  let readAt = Date.now();
  const today = () => {
    if (Date.now() - readAt > FRESH_MS) {
      current = loadAuthUser(ctx.db, auth.user.id);
      readAt = Date.now();
    }
    return current;
  };
  const within = (pageId: number | null, mounts: number[] | null) => (pageId === null ? mounts === null : ctx.pages.exists(pageId) && ctx.pages.isWithin(pageId, mounts));
  return {
    id: auth.user.id,
    name: auth.user.name,
    email: auth.user.email,
    can: (permission) => {
      const user = today();
      return !!user && auth.can(permission) && grants(user.permissions, permission);
    },
    // Oberste Ebene: nur ohne Seitenbereich (wie beim Anlegen im Seitenbaum)
    pageAllowed: (pageId) => {
      const user = today();
      return !!user && within(pageId, auth.user.pageMounts) && within(pageId, user.pageMounts);
    },
  };
}
