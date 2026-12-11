import { genericParts, type ElysiumAnyElement } from '@/elysium/core';
import { isDev } from '@/elysium/config';
import { ElysiumElements, type ElysiumElementProps } from '@/components/elysium/Elements';
import { ElysiumImage } from '@/components/elysium/Image';
import { ElysiumLink } from '@/components/elysium/Link';
import { ElysiumRichText } from '@/components/elysium/RichText';

/**
 * Automatische Darstellung für Inhaltstypen ohne eigene Komponente – z. B. einen Typ, der gerade erst im CMS
 * angelegt wurde. Für volle Kontrolle über das Aussehen: eigene Komponente in diesem Ordner anlegen (im Backend unter
 * Bausteine → Inhaltstypen gibt es dafür ein fertiges Gerüst) und in Elements.tsx eintragen.
 */
export default function Generic({ data, type, fp = '', attrs }: ElysiumElementProps<ElysiumAnyElement['data']>) {
  const el = genericParts(data, fp);
  return (
    <section {...attrs} className="container generic">
      <div className={el.images.length > 0 ? 'intro split' : 'intro'}>
        <div className="copy">
          {el.title && <h2 data-elysium-field={el.title.key}>{el.title.value}</h2>}
          {el.texts.map((t) => (
            <p key={t.key} data-elysium-field={t.key}>
              {t.value}
            </p>
          ))}
          {el.docs.map((d) => (
            <ElysiumRichText key={d.key} doc={d.value} field={d.key} />
          ))}
          {el.links.length > 0 && (
            <p className="actions">
              {el.links.map((l, i) => (
                <ElysiumLink key={i} link={l} className={i === 0 ? 'btn' : 'text-link'}>
                  {l.type === 'page' ? l.title : 'Mehr erfahren'}
                </ElysiumLink>
              ))}
            </p>
          )}
        </div>
        {el.images.length > 0 && (
          <div className="media">
            <ElysiumImage image={el.images[0]!} width={900} ratio={4 / 3} sizes="(min-width: 900px) 50vw, 100vw" />
          </div>
        )}
      </div>

      {el.lists.map((list) => (
        <div key={list.key} className="cards">
          {list.items.map((item, i) => (
            <article key={i} className={item.links.length > 0 ? 'card linked' : 'card'}>
              {item.images.length > 0 && (
                <div className="card-media">
                  <ElysiumImage image={item.images[0]!} width={720} ratio={3 / 2} sizes="(min-width: 1000px) 33vw, 100vw" />
                </div>
              )}
              <div className="card-body">
                {item.title && <h3 data-elysium-field={item.title.key}>{item.title.value}</h3>}
                {item.texts.map((t) => (
                  <p key={t.key} data-elysium-field={t.key}>
                    {t.value}
                  </p>
                ))}
                {item.docs.map((d) => (
                  <ElysiumRichText key={d.key} doc={d.value} field={d.key} />
                ))}
                {item.links.length > 0 && (
                  <ElysiumLink link={item.links[0]!} className="text-link">
                    Mehr erfahren
                  </ElysiumLink>
                )}
              </div>
            </article>
          ))}
        </div>
      ))}

      {el.nested.map((n) => (
        <ElysiumElements key={n.key} elements={n.elements} nested prefix={`${n.key}.`} />
      ))}

      {isDev && (
        <p className="hint">
          Automatische Darstellung für „{type}“ – für ein eigenes Aussehen eine Komponente in <code>components/elysium/elements</code> anlegen.
        </p>
      )}
    </section>
  );
}
