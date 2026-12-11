import type { CtaData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';
import { ElysiumLink } from '@/components/elysium/Link';

export default function Cta({ data, fp = '', attrs }: ElysiumElementProps<CtaData>) {
  return (
    <section {...attrs} className="container cta-wrap">
      <div className={`cta tone-${data.tone ?? 'light'}`}>
        <div className="cta-copy">
          <h2 data-elysium-field={`${fp}title`}>{data.title}</h2>
          {data.text && <p data-elysium-field={`${fp}text`}>{data.text}</p>}
        </div>
        {data.buttonLabel && data.link && (
          <ElysiumLink link={data.link} className="btn btn-inverse" data-elysium-field={`${fp}buttonLabel`}>
            {data.buttonLabel}
          </ElysiumLink>
        )}
      </div>
    </section>
  );
}
