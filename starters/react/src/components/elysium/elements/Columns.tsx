import type { ColumnsData } from '@/types/elysium';
import { ElysiumElements, type ElysiumElementProps } from '@/components/elysium/Elements';

// Verschachtelte Elemente (Feldart „Elemente“) – stellt einfach wieder ElysiumElements dar
export default function Columns({ data, fp = '', attrs }: ElysiumElementProps<ColumnsData>) {
  return (
    <section {...attrs} className="container columns">
      <ElysiumElements elements={data.left ?? []} nested prefix={`${fp}left.`} />
      <ElysiumElements elements={data.right ?? []} nested prefix={`${fp}right.`} />
    </section>
  );
}
