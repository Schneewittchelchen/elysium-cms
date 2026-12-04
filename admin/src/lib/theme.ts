/**
 * Primärfarben im Stil der Tailwind-Paletten.
 * Hell: Stufe 600 (Hover 700), Dunkel: Stufe 400 (Hover 300).
 * Abgeleitete Töne (soft/softer) entstehen per color-mix – so passt alles automatisch.
 */
export interface BrandColor {
  key: string;
  label: string;
  light: [base: string, hover: string];
  dark: [base: string, hover: string];
}

export const BRAND_COLORS: BrandColor[] = [
  { key: 'green', label: 'Grün', light: ['#12a150', '#0e8a44'], dark: ['#22c768', '#3bd47b'] },
  { key: 'emerald', label: 'Smaragd', light: ['#059669', '#047857'], dark: ['#34d399', '#6ee7b7'] },
  { key: 'teal', label: 'Petrol', light: ['#0d9488', '#0f766e'], dark: ['#2dd4bf', '#5eead4'] },
  { key: 'cyan', label: 'Cyan', light: ['#0891b2', '#0e7490'], dark: ['#22d3ee', '#67e8f9'] },
  { key: 'sky', label: 'Himmel', light: ['#0284c7', '#0369a1'], dark: ['#38bdf8', '#7dd3fc'] },
  { key: 'blue', label: 'Blau', light: ['#2563eb', '#1d4ed8'], dark: ['#60a5fa', '#93c5fd'] },
  { key: 'indigo', label: 'Indigo', light: ['#4f46e5', '#4338ca'], dark: ['#818cf8', '#a5b4fc'] },
  { key: 'violet', label: 'Violett', light: ['#7c3aed', '#6d28d9'], dark: ['#a78bfa', '#c4b5fd'] },
  { key: 'purple', label: 'Lila', light: ['#9333ea', '#7e22ce'], dark: ['#c084fc', '#d8b4fe'] },
  { key: 'fuchsia', label: 'Fuchsia', light: ['#c026d3', '#a21caf'], dark: ['#e879f9', '#f0abfc'] },
  { key: 'pink', label: 'Pink', light: ['#db2777', '#be185d'], dark: ['#f472b6', '#f9a8d4'] },
  { key: 'rose', label: 'Rose', light: ['#e11d48', '#be123c'], dark: ['#fb7185', '#fda4af'] },
  { key: 'red', label: 'Rot', light: ['#dc2626', '#b91c1c'], dark: ['#f87171', '#fca5a5'] },
  { key: 'orange', label: 'Orange', light: ['#ea580c', '#c2410c'], dark: ['#fb923c', '#fdba74'] },
  { key: 'amber', label: 'Bernstein', light: ['#b45309', '#92400e'], dark: ['#fbbf24', '#fcd34d'] },
  { key: 'slate', label: 'Graphit', light: ['#334155', '#1e293b'], dark: ['#cbd5e1', '#e2e8f0'] },
];

function vars([base, hover]: [string, string], surface: string, onBrand: string) {
  return [
    `--brand:${base}`,
    `--brand-hover:${hover}`,
    `--brand-soft:color-mix(in srgb, ${base} 13%, ${surface})`,
    `--brand-softer:color-mix(in srgb, ${base} 6%, ${surface})`,
    `--on-brand:${onBrand}`,
  ].join(';');
}

/** Setzt die Primärfarbe für Hell- und Dunkelmodus (überschreibt tokens.css). */
export function applyBrand(key: string | undefined | null) {
  const color = BRAND_COLORS.find((c) => c.key === key) ?? BRAND_COLORS[0]!;
  const light = vars(color.light, '#ffffff', '#ffffff');
  const dark = vars(color.dark, '#161618', '#0b0b0d');
  let el = document.getElementById('elysium-brand') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'elysium-brand';
    document.head.appendChild(el);
  }
  el.textContent = `:root{${light}}@media (prefers-color-scheme: dark){:root:not([data-theme='light']){${dark}}}:root[data-theme='dark']{${dark}}`;
}
