import type { TextImageData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';
import { ElysiumImage } from '@/components/elysium/Image';
import { ElysiumRichText } from '@/components/elysium/RichText';

export default function TextImage({ data, fp = '', attrs }: ElysiumElementProps<TextImageData>) {
  return (
    <section {...attrs} className={data.imagePosition === 'right' ? 'container split reverse' : 'container split'}>
      <div className="split-media">
        <ElysiumImage image={data.image} width={900} ratio={4 / 3} sizes="(min-width: 900px) 50vw, 100vw" />
      </div>
      <div className="split-copy">
        {data.headline && <h2 data-elysium-field={`${fp}headline`}>{data.headline}</h2>}
        {data.body && <ElysiumRichText doc={data.body} field={`${fp}body`} />}
      </div>
    </section>
  );
}
