import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { linkTarget } from '@/elysium/core';
import type { ElysiumLink as LinkValue } from '@/types/elysium';
import { RouterLink } from './RouterLink';

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'target'> & {
  link: LinkValue | null;
  children?: ReactNode;
  /** Feldpfad für die Inline-Bearbeitung – landet wie `className` auf dem `<a>` */
  'data-elysium-field'?: string;
};

/** Ein Link-Feld aus dem CMS: Seiten der eigenen Website über den Router, alles andere als geprüfte Adresse */
export function ElysiumLink({ link, children, ...rest }: Props) {
  const target = linkTarget(link);
  if (!target) return null;
  if ('to' in target) {
    return (
      <RouterLink to={target.to} target={target.newTab ? '_blank' : undefined} {...rest}>
        {children ?? target.label}
      </RouterLink>
    );
  }
  return (
    <a href={target.href} target={target.newTab ? '_blank' : undefined} rel="noopener" {...rest}>
      {children ?? target.label}
    </a>
  );
}
