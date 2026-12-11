import { Component, input } from '@angular/core';
import type { TextImageData } from '../../../types/elysium';
import { ElysiumImage } from '../image.component';
import { ElysiumRichText } from '../rich-text.component';

@Component({
  selector: 'section[elysium-text-image]',
  imports: [ElysiumImage, ElysiumRichText],
  host: { class: 'container split', '[class.reverse]': "data().imagePosition === 'right'" },
  template: `
    <div class="split-media">
      <elysium-image [image]="data().image" [width]="900" [ratio]="4 / 3" sizes="(min-width: 900px) 50vw, 100vw" />
    </div>
    <div class="split-copy">
      @if (data().headline) {
        <h2 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h2>
      }
      @if (data().body) {
        <elysium-rich-text [doc]="data().body" [field]="fp() + 'body'" />
      }
    </div>
  `,
})
export class TextImageElement {
  readonly data = input.required<TextImageData>();
  readonly fp = input('');
}
