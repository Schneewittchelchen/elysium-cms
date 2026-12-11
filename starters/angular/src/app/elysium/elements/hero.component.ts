import { Component, input } from '@angular/core';
import type { HeroData } from '../../../types/elysium';
import { ElysiumImage } from '../image.component';
import { ElysiumLink } from '../link.component';

/** fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
@Component({
  selector: 'section[elysium-hero]',
  imports: [ElysiumImage, ElysiumLink],
  host: { class: 'hero', '[class.plain]': '!data().image' },
  template: `
    <div class="container hero-grid">
      <div class="hero-copy">
        <h1 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h1>
        @if (data().subline) {
          <p class="lead" [attr.data-elysium-field]="fp() + 'subline'">{{ data().subline }}</p>
        }
        @if (data().ctaLabel && data().ctaLink) {
          <a [elysiumLink]="data().ctaLink" class="btn" [attr.data-elysium-field]="fp() + 'ctaLabel'">{{ data().ctaLabel }}</a>
        }
      </div>
      @if (data().image) {
        <div class="hero-media">
          <elysium-image [image]="data().image" [width]="1100" [ratio]="1" sizes="(min-width: 900px) 46vw, 100vw" eager />
        </div>
      }
    </div>
  `,
})
export class HeroElement {
  readonly data = input.required<HeroData>();
  readonly fp = input('');
}
