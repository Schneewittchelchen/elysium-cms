import { Component, computed, input } from '@angular/core';
import type { FaqData } from '../../../types/elysium';

@Component({
  selector: 'section[elysium-faq]',
  host: { class: 'container faq', '[class.single]': '!data().headline' },
  template: `
    @if (data().headline) {
      <h2 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h2>
    }
    <div class="faq-list">
      @for (item of items(); track item._uid ?? i; let i = $index) {
        <details>
          <summary><span [attr.data-elysium-field]="fp() + 'items.' + i + '.question'">{{ item.question }}</span></summary>
          <p [attr.data-elysium-field]="fp() + 'items.' + i + '.answer'">{{ item.answer }}</p>
        </details>
      }
    </div>
  `,
})
export class FaqElement {
  readonly data = input.required<FaqData>();
  readonly fp = input('');

  protected readonly items = computed(() => this.data().items ?? []);
}
