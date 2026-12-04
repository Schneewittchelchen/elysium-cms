<script setup lang="ts">
import { computed } from 'vue';
import { PhCaretDown, PhCheck, PhTranslate } from '@phosphor-icons/vue';
import PopMenu from './PopMenu.vue';
import { session } from '../lib/session';

export type LanguageState = 'default' | 'published' | 'draft' | 'translated' | 'missing';

/**
 * Sprache wählen – überall derselbe Knopf mit Auswahlliste (bleibt gleich groß, egal wie viele Sprachen eingerichtet
 * sind). Die Liste sagt zu jeder Sprache, wie weit sie ist.
 */
const props = withDefaults(
  defineProps<{
    current: string;
    state: (code: string) => LanguageState;
    /** Sprachen, in denen das Original eines übersetzten Elements seitdem geändert wurde */
    outdated?: (code: string) => boolean;
    disabled?: boolean;
    buttonClass?: string;
    align?: 'left' | 'right';
  }>(),
  { outdated: undefined, disabled: false, buttonClass: 'btn btn-ghost btn-sm', align: 'right' },
);
const emit = defineEmits<{ select: [code: string] }>();

const NOTES: Record<LanguageState, string> = {
  default: 'Original',
  published: 'Übersetzt und veröffentlicht',
  draft: 'Übersetzt, noch nicht veröffentlicht',
  translated: 'Übersetzt',
  missing: 'Noch nicht übersetzt',
};
const items = computed(() =>
  session.languages.map((l) => ({ ...l, note: props.outdated?.(l.code) ? `${NOTES[props.state(l.code)]} · Original geändert` : NOTES[props.state(l.code)] })),
);
const currentName = computed(() => session.languages.find((l) => l.code === props.current)?.name ?? props.current);
</script>

<template>
  <PopMenu :width="290" :align="align">
    <template #trigger>
      <button type="button" :class="buttonClass" :disabled="disabled" aria-label="Sprache wählen">
        <PhTranslate :size="15" /> {{ currentName }} <PhCaretDown :size="11" />
      </button>
    </template>
    <button
      v-for="l in items"
      :key="l.code"
      type="button"
      class="menu-item h-auto py-2"
      role="menuitemradio"
      :aria-checked="l.code === current"
      @click="l.code !== current && emit('select', l.code)"
    >
      <PhCheck v-if="l.code === current" :size="17" weight="bold" class="shrink-0 !text-brand" />
      <span v-else class="size-[17px] shrink-0" />
      <span class="min-w-0 flex-1">
        <span class="block font-medium">{{ l.name }}</span>
        <span class="block text-[12px] leading-snug text-ink-3">{{ l.note }}</span>
      </span>
    </button>
  </PopMenu>
</template>
