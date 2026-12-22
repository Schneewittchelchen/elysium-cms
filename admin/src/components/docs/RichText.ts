import { h, type FunctionalComponent } from 'vue';

/** `Code` und **fett** im Fließtext – als einzelne Knoten, nie als eingesetztes HTML */
export const RichText: FunctionalComponent<{ text: string }> = (props) =>
  props.text
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((t) =>
      t.startsWith('`')
        ? h('code', { class: 'rounded-[5px] bg-sunk px-1.5 py-0.5 font-mono text-[0.9em] break-words text-ink' }, t.slice(1, -1))
        : t.startsWith('**')
          ? h('strong', { class: 'font-semibold text-ink' }, t.slice(2, -2))
          : t,
    );
RichText.props = ['text'];
