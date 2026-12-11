import type { AnchorHTMLAttributes } from 'react';
import { Link } from 'react-router';

/**
 * Link auf eine Seite der eigenen Website – über den Router, ohne die Seite neu zu laden.
 * Die einzige Datei unter components/elysium, die sich zwischen der React- und der Next-Vorlage unterscheidet.
 */
export type RouterLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { to: string };

export function RouterLink({ to, ...rest }: RouterLinkProps) {
  return <Link to={to} {...rest} />;
}
