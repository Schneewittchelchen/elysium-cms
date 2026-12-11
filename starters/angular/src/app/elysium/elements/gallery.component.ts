import { Component, computed, input } from '@angular/core';
import { galleryLayout } from '../../../elysium/core';
import type { GalleryData } from '../../../types/elysium';
import { ElysiumImage } from '../image.component';

@Component({
  selector: 'section[elysium-gallery]',
  imports: [ElysiumImage],
  host: { class: 'container gallery' },
  template: `
    @if (data().headline) {
      <div class="section-head">
        <h2 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h2>
      </div>
    }
    <div class="gallery-grid" [class.featured]="layout().featured" [class.wide]="layout().columns === 1" [style.--columns]="layout().columns">
      @for (item of images(); track item._uid ?? i; let i = $index) {
        <figure>
          <elysium-image [image]="item.image" [width]="900" [ratio]="1" sizes="(min-width: 900px) 40vw, 100vw" />
          @if (item.caption) {
            <figcaption [attr.data-elysium-field]="fp() + 'images.' + i + '.caption'">{{ item.caption }}</figcaption>
          }
        </figure>
      }
    </div>
  `,
})
export class GalleryElement {
  readonly data = input.required<GalleryData>();
  readonly fp = input('');

  protected readonly images = computed(() => this.data().images ?? []);
  protected readonly layout = computed(() => galleryLayout(this.images().length));
}
