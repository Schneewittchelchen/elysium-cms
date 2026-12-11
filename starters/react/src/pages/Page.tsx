import { useEffect } from 'react';
import { Link } from 'react-router';
import { pageHead } from '../elysium/core';
import { applyHead } from '../elysium/head';
import { useElysiumPage } from '../elysium/page';
import { ElysiumElements } from '../components/elysium/Elements';

/** Jede Seite aus dem CMS: Kopfangaben, Brotkrumen, Elemente, Unterseiten */
export default function Page() {
  const { data, inPreview } = useElysiumPage();
  const page = data?.page;

  useEffect(() => {
    if (!data) return applyHead({ title: '', lang: 'de' });
    const head = pageHead(data);
    applyHead({ ...head, ogTitle: data.page.meta.seoTitle || undefined });
  }, [data]);

  return (
    <div>
      {!page && inPreview ? (
        <div className="container preview-wait">Vorschau wird geladen …</div>
      ) : page ? (
        <>
          {page.breadcrumbs.length > 0 && (
            <nav className="container breadcrumbs" aria-label="Brotkrumen">
              {page.breadcrumbs.map((b) => [
                <Link key={b.id} to={b.path}>
                  {b.title}
                </Link>,
                <span key={`${b.id}-sep`} className="sep" aria-hidden="true">
                  /
                </span>,
              ])}
              <span aria-current="page">{page.title}</span>
            </nav>
          )}

          <ElysiumElements elements={page.elements} />

          {!page.elements.length && <div className="container empty">Diese Seite hat noch keine Inhalte.</div>}

          {page.children.length > 0 && (
            <section className="container children">
              <p className="eyebrow">Mehr in diesem Bereich</p>
              <div className="child-grid">
                {page.children.map((c) => (
                  <Link key={c.id} to={c.path} className="child-card">
                    {c.title} <span>→</span>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}
