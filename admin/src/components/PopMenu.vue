<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    align?: 'left' | 'right';
    width?: number;
    /**
     * Wo das Menü aufgeht: unter dem Auslöser (Standard; ist unten kein Platz, darüber), darüber oder rechts daneben
     * (bündig mit seiner Unterkante – z. B. am unteren Ende einer eingeklappten Seitenleiste)
     */
    placement?: 'bottom' | 'top' | 'right';
    /** Genau so breit wie der Auslöser und bündig mit ihm (z. B. das Profil-Menü in der Seitenleiste) */
    matchWidth?: boolean;
    /** Abstand zum Auslöser in px (ohne Angabe: 4 unten, 6 oben, 8 rechts) */
    offset?: number;
    /**
     * Das Menü richtet sich an einem umgebenden Element aus statt am Auslöser (CSS-Selektor, gesucht nach außen) und
     * ist so breit wie dieses – z. B. das Punkte-Menü im schmalen Seitenbaum: Es bleibt im Baum, statt daneben hineinzuragen.
     */
    anchor?: string;
    /** Rand zum Anker links und rechts in px */
    anchorInset?: number;
  }>(),
  { align: 'right', width: 220, placement: 'bottom', matchWidth: false, offset: undefined, anchor: undefined, anchorInset: 0 },
);
const open = ref(false);
const pos = ref({ top: 0, left: 0 });
const menuWidth = ref(props.width);
const trigger = ref<HTMLElement | null>(null);
const menu = ref<HTMLElement | null>(null);

async function toggle() {
  if (open.value) return close();
  const rect = trigger.value!.getBoundingClientRect();
  const box = props.anchor ? trigger.value!.closest(props.anchor)?.getBoundingClientRect() : undefined;
  const width = box ? box.width - 2 * props.anchorInset : props.matchWidth && props.placement !== 'right' ? rect.width : props.width;
  menuWidth.value = Math.min(width, window.innerWidth - 16);
  const gap = (fallback: number) => props.offset ?? fallback;
  const left = box ? box.left + props.anchorInset : props.placement === 'right' ? rect.right + gap(8) : props.matchWidth ? rect.left : props.align === 'right' ? rect.right - width : rect.left;
  pos.value = { top: rect.bottom + gap(4), left: Math.max(8, Math.min(left, window.innerWidth - width - 8)) };
  open.value = true;
  await nextTick();
  const h = menu.value?.offsetHeight ?? 0;
  if (props.placement === 'right') pos.value.top = Math.max(8, rect.bottom - h);
  else if (props.placement === 'top' || pos.value.top + h > window.innerHeight - 8) pos.value.top = Math.max(8, rect.top - h - gap(6));
  setTimeout(() => {
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
  });
}

function close() {
  open.value = false;
  window.removeEventListener('mousedown', onOutside);
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('scroll', onScroll, true);
}

function onOutside(e: MouseEvent) {
  if (!menu.value?.contains(e.target as Node) && !trigger.value?.contains(e.target as Node)) close();
}
/** Scrollt die Seite, stünde das Menü falsch – Scrollen im Menü selbst (lange Listen) lässt es offen */
function onScroll(e: Event) {
  if (!menu.value?.contains(e.target as Node)) close();
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') close();
}

onBeforeUnmount(close);
defineExpose({ close });
</script>

<template>
  <span ref="trigger" class="inline-flex" @click.stop.prevent="toggle">
    <slot name="trigger" :open="open" />
  </span>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menu"
      role="menu"
      class="fixed z-[120] max-h-[calc(100dvh-16px)] animate-rise overflow-y-auto rounded-md border border-line bg-surface p-[5px] shadow-float"
      :style="{ top: `${pos.top}px`, left: `${pos.left}px`, width: `${menuWidth}px` }"
      @click="close"
    >
      <slot :close="close" />
    </div>
  </Teleport>
</template>
