import type { HeroData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';
import { ElysiumImage } from '@/components/elysium/Image';
import { ElysiumLink } from '@/components/elysium/Link';

/** fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
export default function Hero({ data, fp = '', attrs }: ElysiumElementProps<HeroData>) {
  return (
    <section {...attrs} className={data.image ? 'hero' : 'hero plain'}>
      <div className="container hero-grid">
        <div className="hero-copy">
          <h1 data-elysium-field={`${fp}headline`}>{data.headline}</h1>
          {data.subline && (
            <p className="lead" data-elysium-field={`${fp}subline`}>
              {data.subline}
            </p>
          )}
          {data.ctaLabel && data.ctaLink && (
            <ElysiumLink link={data.ctaLink} className="btn" data-elysium-field={`${fp}ctaLabel`}>
              {data.ctaLabel}
            </ElysiumLink>
          )}
        </div>
        {data.image && (
          <div className="hero-media">
            <ElysiumImage image={data.image} width={1100} ratio={1} sizes="(min-width: 900px) 46vw, 100vw" eager />
          </div>
        )}
      </div>
    </section>
  );
}
