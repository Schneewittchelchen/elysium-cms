import type { CSSProperties } from 'react';
import { galleryLayout } from '@/elysium/core';
import type { GalleryData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';
import { ElysiumImage } from '@/components/elysium/Image';

export default function Gallery({ data, fp = '', attrs }: ElysiumElementProps<GalleryData>) {
  const layout = galleryLayout(data.images?.length ?? 0);
  const gridClass = ['gallery-grid', layout.featured && 'featured', layout.columns === 1 && 'wide'].filter(Boolean).join(' ');
  return (
    <section {...attrs} className="container gallery">
      {data.headline && (
        <div className="section-head">
          <h2 data-elysium-field={`${fp}headline`}>{data.headline}</h2>
        </div>
      )}
      <div className={gridClass} style={{ '--columns': layout.columns } as CSSProperties}>
        {(data.images ?? []).map((item, i) => (
          <figure key={item._uid ?? i}>
            <ElysiumImage image={item.image} width={900} ratio={1} sizes="(min-width: 900px) 40vw, 100vw" />
            {item.caption && <figcaption data-elysium-field={`${fp}images.${i}.caption`}>{item.caption}</figcaption>}
          </figure>
        ))}
      </div>
    </section>
  );
}
