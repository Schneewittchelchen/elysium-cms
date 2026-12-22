<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { can } from '../lib/session';
import type { SectionTab } from '../lib/sections';
import { useUpdateBadge } from '../lib/update';

/** Reiter eines Bereichs (z. B. Benutzer | Rollen) – oben in jeder Ansicht, die dazugehört */
const props = defineProps<{ tabs: SectionTab[] }>();
const route = useRoute();
const visible = computed(() => props.tabs.filter((t) => !t.perm || can(t.perm)));
const update = useUpdateBadge();

const parts = (to: string) => {
  const [path = '', query = ''] = to.split('?');
  return { path, tab: new URLSearchParams(query).get('tab') };
};
const onPath = (path: string) => route.path === path || (path !== '/' && route.path.startsWith(`${path}/`));
function active(t: SectionTab) {
  const { path, tab } = parts(t.to);
  if (!onPath(path)) return false;
  // Gemeint ist der genaueste Reiter (/settings/update statt /settings)
  if (visible.value.some((o) => parts(o.to).path.length > path.length && onPath(parts(o.to).path))) return false;
  if (tab) return route.query.tab === tab;
  // Der Reiter ohne Zusatz gilt, solange kein Geschwister mit Zusatz gemeint ist
  return !visible.value.some((o) => parts(o.to).path === path && parts(o.to).tab && route.query.tab === parts(o.to).tab);
}

// Schmal laufen die Reiter seitlich: den offenen ins Bild holen
const nav = ref<HTMLElement | null>(null);
onMounted(() => {
  const current = nav.value?.querySelector<HTMLElement>('[aria-current]');
  if (current) nav.value!.scrollLeft = current.offsetLeft - nav.value!.offsetLeft - 24;
});
</script>

<template>
  <nav v-if="visible.length > 1" ref="nav" class="seg mb-7" aria-label="Bereich" data-tour="section-tabs">
    <RouterLink v-for="t in visible" :key="t.to" :to="t.to" class="seg-item hover:no-underline" :aria-pressed="active(t)" :aria-current="active(t) ? 'page' : undefined">{{ t.label }}<span v-if="t.dot === 'update' && update.available.value" class="size-2 rounded-full bg-brand" role="img" :title="`Version ${update.version.value} ist da`" :aria-label="`Version ${update.version.value} ist da`" /><span v-if="t.count" class="rounded-full bg-brand-soft px-1.5 font-mono text-[12px] leading-[18px] text-brand tabular-nums">{{ t.count }}</span></RouterLink>
  </nav>
</template>
