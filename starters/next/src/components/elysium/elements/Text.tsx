import type { TextData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';
import { ElysiumRichText } from '@/components/elysium/RichText';

export default function Text({ data, fp = '', attrs }: ElysiumElementProps<TextData>) {
  return (
    <section {...attrs} className="container narrow">
      {data.headline && <h2 data-elysium-field={`${fp}headline`}>{data.headline}</h2>}
      {data.body && <ElysiumRichText doc={data.body} field={`${fp}body`} />}
    </section>
  );
}
