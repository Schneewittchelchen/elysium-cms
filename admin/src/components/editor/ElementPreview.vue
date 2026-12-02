<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { PhArrowRight, PhCheck, PhFilePdf, PhImage, PhLinkSimple, PhVideoCamera, PhX } from '@phosphor-icons/vue';
import { getMedia, getRecords, pageStore, typeStore } from '../../lib/stores';
import type { FieldDef, Media } from '../../lib/types';

/**
 * Visuelle Kurzansicht eines Content-Elements: zeigt, was gepflegt ist,
 * damit man im eingeklappten Zustand sofort sieht, wo man hinklicken muss.
 * Funktioniert generisch für jeden Inhaltstyp anhand der Felddefinitionen.
 */
const props = defineProps<{ fields: FieldDef[]; data: Record<string, unknown> }>();

function plain(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return '';
  const node = doc as { text?: string; content?: unknown[]; type?: string };
  if (typeof node.text === 'string') return node.text;
  const inner = (node.content ?? []).map(plain).join(node.type === 'doc' ? ' ' : '');
  return ['paragraph', 'heading', 'listItem'].includes(node.type ?? '') ? `${inner} ` : inner;
}

const filled = (v: unknown) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);

/** Das erste Textfeld wird zur „Überschrift“ der Vorschau */
const titleField = computed(() => props.fields.find((f) => f.type === 'text' && filled(props.data[f.key])));
const title = computed(() => (titleField.value ? String(props.data[titleField.value.key]) : ''));

const isButtonLabel = (f: FieldDef) => f.type === 'text' && /button|cta|label/i.test(f.key);

const textBlocks = computed(() =>
  props.fields
    .filter((f) => f !== titleField.value && !isButtonLabel(f) && (f.type === 'text' || f.type === 'textarea' || f.type === 'richtext'))
    .map((f) => ({ key: f.key, label: f.label, text: f.type === 'richtext' ? plain(props.data[f.key]).trim() : String(props.data[f.key] ?? '') }))
    .filter((b) => b.text.trim()),
);

const mediaIds = computed(() => {
  const ids: number[] = [];
  for (const f of props.fields) {
    const v = props.data[f.key];
    if (f.type === 'media' && typeof v === 'number') ids.push(v);
    if (f.type === 'repeater' && Array.isArray(v)) {
      for (const item of v as Record<string, unknown>[]) {
        for (const sub of f.fields ?? []) if (sub.type === 'media' && typeof item[sub.key] === 'number') ids.push(item[sub.key] as number);
      }
    }
  }
  return ids.slice(0, 6);
});

const media = ref<Media[]>([]);
watchEffect(async () => {
  const ids = mediaIds.value;
  media.value = (await Promise.all(ids.map((id) => getMedia(id)))).filter((m): m is Media => !!m);
});

const links = computed(() =>
  props.fields
    .filter((f) => f.type === 'link' && filled(props.data[f.key]))
    .map((f) => {
      const v = props.data[f.key] as { type: string; pageId?: number; url?: string };
      if (v.type === 'page') {
        const page = pageStore.pages.find((p) => p.id === v.pageId);
        return { key: f.key, label: f.label, target: page ? page.path : 'Seite gelöscht', internal: true };
      }
      return { key: f.key, label: f.label, target: v.url ?? '', internal: false };
    }),
);

/** Text eines Buttons, falls es ein Feld wie „ctaLabel“ / „buttonLabel“ gibt */
const buttonLabel = computed(() => {
  const f = props.fields.find((x) => x.type === 'text' && /button|cta|label/i.test(x.key) && x !== titleField.value);
  return f ? String(props.data[f.key] ?? '') : '';
});

const repeaters = computed(() =>
  props.fields
    .filter((f) => f.type === 'repeater')
    .map((f) => {
      const items = (Array.isArray(props.data[f.key]) ? props.data[f.key] : []) as Record<string, unknown>[];
      const first = (f.fields ?? []).find((s) => s.type === 'text' || s.type === 'textarea');
      return { key: f.key, label: f.label, count: items.length, titles: items.slice(0, 4).map((it, i) => (first && String(it[first.key] ?? '').trim()) || `Eintrag ${i + 1}`) };
    })
    .filter((r) => r.count > 0),
);

const nested = computed(() =>
  props.fields
    .filter((f) => f.type === 'blocks')
    .map((f) => {
      const list = (Array.isArray(props.data[f.key]) ? props.data[f.key] : []) as { type: string; data: Record<string, unknown> }[];
      return {
        key: f.key,
        label: f.label,
        items: list.slice(0, 4).map((b) => {
          const first = Object.values(b.data ?? {}).find((v) => typeof v === 'string' && v.trim());
          return { type: typeStore.types.find((t) => t.key === b.type)?.name ?? b.type, text: (first as string | undefined) ?? '' };
        }),
        count: list.length,
      };
    })
    .filter((n) => n.count > 0),
);

// Titel verknüpfter Datensätze (aus dem Cache, nachgeladen)
const recordTitles = ref<Record<string, Map<number, string>>>({});
watchEffect(() => {
  for (const f of props.fields) {
    if (f.type !== 'record' || !f.recordType || recordTitles.value[f.recordType]) continue;
    const type = f.recordType;
    recordTitles.value[type] = new Map();
    getRecords(type).then((list) => (recordTitles.value[type] = new Map(list.map((r) => [r.id, r.title]))));
  }
});

const facts = computed(() =>
  props.fields
    .filter((f) => ['select', 'boolean', 'number', 'date', 'record'].includes(f.type) && filled(props.data[f.key]))
    .map((f) => {
      const v = props.data[f.key];
      let value: string;
      if (f.type === 'select') {
        const list = Array.isArray(v) ? v : [v];
        value = list.map((x) => f.options?.find((o) => o.value === x)?.label ?? String(x)).join(', ');
      } else if (f.type === 'boolean') value = v ? 'Ja' : 'Nein';
      else if (f.type === 'date') value = new Date(String(v)).toLocaleDateString('de-DE');
      else if (f.type === 'record') {
        const ids = (Array.isArray(v) ? v : [v]) as number[];
        const titles = recordTitles.value[f.recordType ?? ''];
        value = ids.map((id) => titles?.get(id) ?? `#${id}`).join(', ');
      }
      else value = String(v);
      return { key: f.key, label: f.label, value, bool: f.type === 'boolean' ? !!v : null };
    }),
);

const missingRequired = computed(() => props.fields.filter((f) => f.required && !filled(props.data[f.key])).map((f) => f.label));
const empty = computed(
  () => !title.value && !textBlocks.value.length && !mediaIds.value.length && !links.value.length && !repeaters.value.length && !facts.value.length && !nested.value.length,
);
</script>

<template>
  <div class="flex gap-5">
    <div class="min-w-0 flex-1">
      <p v-if="empty" class="text-[14.5px] text-ink-3 italic">Noch nichts gepflegt – klicken zum Ausfüllen.</p>

      <p v-if="title" class="text-[19px] leading-snug font-semibold tracking-[-0.02em] text-ink">{{ title }}</p>

      <p
        v-for="b in textBlocks.slice(0, 2)"
        :key="b.key"
        class="mt-1.5 line-clamp-2 text-[14.5px] leading-relaxed text-ink-2"
        :title="b.label"
      >
        {{ b.text }}
      </p>

      <!-- Repeater als Liste -->
      <div v-for="r in repeaters" :key="r.key" class="mt-3">
        <p class="mb-1.5 text-[12.5px] font-medium text-ink-3">{{ r.label }} · {{ r.count }}</p>
        <ul class="flex flex-col gap-1">
          <li v-for="(t, i) in r.titles" :key="i" class="flex items-center gap-2 text-[14px] text-ink-2">
            <span class="grid size-5 shrink-0 place-items-center rounded-full bg-sunk font-mono text-[10.5px] text-ink-3">{{ i + 1 }}</span>
            <span class="truncate">{{ t }}</span>
          </li>
          <li v-if="r.count > r.titles.length" class="pl-7 text-[13px] text-ink-3">+ {{ r.count - r.titles.length }} weitere</li>
        </ul>
      </div>

      <!-- Verschachtelte Elemente -->
      <div v-if="nested.length" class="mt-3 grid gap-2" :class="nested.length > 1 && 'sm:grid-cols-2'">
        <div v-for="n in nested" :key="n.key" class="rounded-[10px] border border-dashed border-line-strong px-3 py-2.5">
          <p class="mb-1.5 text-[12.5px] font-medium text-ink-3">{{ n.label }} · {{ n.count }}</p>
          <p v-for="(it, i) in n.items" :key="i" class="truncate text-[14px] text-ink-2">
            <span class="font-medium text-ink">{{ it.type }}</span><template v-if="it.text"> – {{ it.text }}</template>
          </p>
        </div>
      </div>

      <!-- Links / Buttons & kleine Fakten -->
      <div v-if="links.length || facts.length" class="mt-3.5 flex flex-wrap items-center gap-1.5">
        <span
          v-for="l in links"
          :key="l.key"
          class="inline-flex h-7 max-w-[340px] items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[13px]"
          :title="l.label"
        >
          <template v-if="buttonLabel && links.length === 1">
            <span class="font-medium text-ink">{{ buttonLabel }}</span>
            <PhArrowRight :size="12" class="text-ink-3" />
          </template>
          <PhLinkSimple v-else :size="13" class="text-ink-3" />
          <span class="truncate font-mono text-[12px] text-ink-3">{{ l.target }}</span>
        </span>
        <span v-for="f in facts" :key="f.key" class="badge">
          <PhCheck v-if="f.bool === true" :size="12" /><PhX v-else-if="f.bool === false" :size="12" />
          <span class="text-ink-3">{{ f.label }}:</span> {{ f.value }}
        </span>
      </div>

      <p v-if="missingRequired.length" class="mt-3 text-[13px] font-medium text-draft">Fehlt noch: {{ missingRequired.join(', ') }}</p>
    </div>

    <!-- Bilder -->
    <div v-if="mediaIds.length" class="flex shrink-0 gap-1.5">
      <span
        v-for="(m, i) in media.slice(0, mediaIds.length > 1 ? 3 : 1)"
        :key="m.id"
        class="relative grid place-items-center overflow-hidden rounded-[10px] bg-sunk text-ink-3"
        :class="mediaIds.length > 1 ? 'size-[72px]' : 'h-[96px] w-[140px]'"
      >
        <img v-if="m.mime.startsWith('image/')" :src="m.url" :alt="m.alt" class="size-full object-cover" />
        <PhFilePdf v-else-if="m.mime === 'application/pdf'" :size="26" />
        <PhVideoCamera v-else :size="26" />
        <span
          v-if="i === 2 && mediaIds.length > 3"
          class="absolute inset-0 grid place-items-center bg-black/55 text-[14px] font-semibold text-white"
        >+{{ mediaIds.length - 2 }}</span>
      </span>
      <span v-if="!media.length" class="grid h-[96px] w-[140px] place-items-center rounded-[10px] bg-sunk text-ink-3"><PhImage :size="24" /></span>
    </div>
  </div>
</template>
