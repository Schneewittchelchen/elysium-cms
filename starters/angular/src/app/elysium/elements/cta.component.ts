import { Component, input } from '@angular/core';
import type { CtaData } from '../../../types/elysium';
import { ElysiumLink } from '../link.component';

@Component({
  selector: 'section[elysium-cta]',
  imports: [ElysiumLink],
  host: { class: 'container cta-wrap' },
  template: `
    <div class="cta" [class]="'tone-' + (data().tone ?? 'light')">
      <div class="cta-copy">
        <h2 [attr.data-elysium-field]="fp() + 'title'">{{ data().title }}</h2>
        @if (data().text) {
          <p [attr.data-elysium-field]="fp() + 'text'">{{ data().text }}</p>
        }
      </div>
      @if (data().buttonLabel && data().link) {
        <a [elysiumLink]="data().link" class="btn btn-inverse" [attr.data-elysium-field]="fp() + 'buttonLabel'">{{ data().buttonLabel }}</a>
      }
    </div>
  `,
})
export class CtaElement {
  readonly data = input.required<CtaData>();
  readonly fp = input('');
}
