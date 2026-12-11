import type { FaqData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';

export default function Faq({ data, fp = '', attrs }: ElysiumElementProps<FaqData>) {
  return (
    <section {...attrs} className={data.headline ? 'container faq' : 'container faq single'}>
      {data.headline && <h2 data-elysium-field={`${fp}headline`}>{data.headline}</h2>}
      <div className="faq-list">
        {(data.items ?? []).map((item, i) => (
          <details key={item._uid ?? i}>
            <summary>
              <span data-elysium-field={`${fp}items.${i}.question`}>{item.question}</span>
            </summary>
            <p data-elysium-field={`${fp}items.${i}.answer`}>{item.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
