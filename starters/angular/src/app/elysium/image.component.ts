import { Component, booleanAttribute, computed, input } from '@angular/core';
import { fileUrl, imageAttrs, isImage } from '../../elysium/core';
import type { ElysiumMedia } from '../../types/elysium';

/** Bild aus dem CMS: WebP-Varianten in passenden Größen, Zuschnitt um den Fokuspunkt. Andere Dateien als Download-Link. */
@Component({
  selector: 'elysium-image',
  template: `
    @if (img(); as img) {
      <img
        [attr.loading]="eager() ? 'eager' : 'lazy'"
        [attr.sizes]="img.sizes"
        [attr.srcset]="img.srcset"
        [src]="img.src"
        [alt]="img.alt"
        [attr.width]="img.width"
        [attr.height]="img.height ?? null"
        [style.object-position]="img.objectPosition"
        class="m-image"
      />
    } @else if (image(); as media) {
      @if (file(); as href) {
        <a [href]="href" class="file-link" target="_blank" rel="noopener">{{ media.name }}</a>
      }
    }
  `,
})
export class ElysiumImage {
  readonly image = input<ElysiumMedia | null>(null);
  readonly width = input(1200);
  readonly ratio = input<number>();
  readonly sizes = input('100vw');
  readonly eager = input(false, { transform: booleanAttribute });

  protected readonly img = computed(() => {
    const image = this.image();
    return isImage(image) ? imageAttrs(image, { width: this.width(), ratio: this.ratio(), sizes: this.sizes() }) : null;
  });

  /** Andere Dateien: nur eine ungefährliche Adresse wird zum Link */
  protected readonly file = computed(() => fileUrl(this.image()));
}
