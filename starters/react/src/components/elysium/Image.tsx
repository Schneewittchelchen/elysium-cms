import { fileUrl, imageAttrs, isImage } from '@/elysium/core';
import type { ElysiumMedia } from '@/types/elysium';

/** Bild aus dem CMS: WebP-Varianten in passenden Größen, Zuschnitt um den Fokuspunkt. Andere Dateien als Download-Link. */
export function ElysiumImage({
  image,
  width = 1200,
  ratio,
  sizes = '100vw',
  eager = false,
}: {
  image: ElysiumMedia | null;
  width?: number;
  ratio?: number;
  sizes?: string;
  eager?: boolean;
}) {
  const img = isImage(image) ? imageAttrs(image, { width, ratio, sizes }) : null;
  if (img) {
    return (
      <img
        src={img.src}
        srcSet={img.srcset}
        sizes={img.sizes}
        alt={img.alt}
        width={img.width}
        height={img.height}
        loading={eager ? 'eager' : 'lazy'}
        style={{ objectPosition: img.objectPosition }}
        className="m-image"
      />
    );
  }
  // Andere Dateien: nur eine ungefährliche Adresse wird zum Link
  const file = fileUrl(image);
  if (image && file) {
    return (
      <a href={file} className="file-link" target="_blank" rel="noopener">
        {image.name}
      </a>
    );
  }
  return null;
}
