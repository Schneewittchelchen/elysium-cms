import { Component, input } from '@angular/core';
import type { TextData } from '../../../types/elysium';
import { ElysiumRichText } from '../rich-text.component';

@Component({
  selector: 'section[elysium-text]',
  imports: [ElysiumRichText],
  host: { class: 'container narrow' },
  template: `
    @if (data().headline) {
      <h2 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h2>
    }
    @if (data().body) {
      <elysium-rich-text [doc]="data().body" [field]="fp() + 'body'" />
    }
  `,
})
export class TextElement {
  readonly data = input.required<TextData>();
  readonly fp = input('');
}
