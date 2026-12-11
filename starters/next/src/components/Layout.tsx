'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { homePath, isActivePath, navHref } from '@/elysium/core';
import type { ElysiumPageResponse } from '@/types/elysium';

/** Rahmen jeder Seite: Kopf mit Navigation und Sprachumschalter, Fuß mit Seitenübersicht */
export default function Layout({ data, children }: { data: ElysiumPageResponse | null; children: ReactNode }) {
  const pathname = usePathname();
  // Das mobile Menü ist nur auf der Seite offen, auf der es geöffnet wurde – nach einem Seitenwechsel ist es zu
  const [menuOpenAt, setMenuOpenAt] = useState<string | null>(null);
  const menuOpen = menuOpenAt === pathname;
  const site = data?.site;
  const page = data?.page;
  const nav = data?.navigation ?? [];
  const home = homePath(data);

  return (
    <div className="site">
      <header className="site-header">
        <div className="container header-inner">
          <Link href={home} className="brand">
            {site?.name ?? 'Website'}
          </Link>

          <button className="menu-toggle" aria-expanded={menuOpen} aria-label="Menü" onClick={() => setMenuOpenAt(menuOpen ? null : pathname)}>
            <span />
            <span />
          </button>

          <nav className={menuOpen ? 'main-nav open' : 'main-nav'} aria-label="Hauptnavigation">
            {nav.map((item) => (
              <div key={item.id} className="nav-item">
                {item.kind === 'link' ? (
                  <a href={navHref(item)} target={item.newTab ? '_blank' : undefined} rel="noopener">
                    {item.title}
                  </a>
                ) : (
                  <Link href={item.path} className={isActivePath(item.path, pathname) ? 'active' : undefined}>
                    {item.title}
                  </Link>
                )}
                {item.children.length > 0 && (
                  <div className="subnav">
                    {item.children.map((child) => (
                      <Link key={child.id} href={child.path}>
                        {child.title}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </nav>

          {page && (page.alternates?.length ?? 0) > 1 && (
            <div className="lang-switch">
              {page.alternates.map((alt) => (
                <Link key={alt.lang} href={alt.path} className={alt.lang === page.lang ? 'active' : undefined}>
                  {alt.lang}
                </Link>
              ))}
            </div>
          )}
        </div>
      </header>

      <main>{children}</main>

      <footer className="site-footer">
        <div className="container footer-top">
          <div>
            <Link href={home} className="footer-brand">
              {site?.name ?? 'Website'}
            </Link>
            <p className="footer-note">Alle Inhalte dieser Website werden in Elysium CMS gepflegt.</p>
          </div>
          {nav.length > 0 && (
            <nav className="footer-nav" aria-label="Seitenübersicht">
              {nav.map((item) => (
                <div key={item.id}>
                  {item.kind === 'link' ? (
                    <a className="top" href={navHref(item)} target={item.newTab ? '_blank' : undefined} rel="noopener">
                      {item.title}
                    </a>
                  ) : (
                    <Link className="top" href={item.path}>
                      {item.title}
                    </Link>
                  )}
                  {item.children.map((child) => (
                    <Link key={child.id} className="sub" href={child.path}>
                      {child.title}
                    </Link>
                  ))}
                </div>
              ))}
            </nav>
          )}
        </div>
        <div className="container footer-bottom">
          {/* Ein einziger Textknoten – sonst setzt der Browser die Zeile minimal anders als die anderen Vorlagen */}
          <span>{`© ${new Date().getFullYear()} ${site?.name ?? ''}`}</span>
        </div>
      </footer>
    </div>
  );
}
