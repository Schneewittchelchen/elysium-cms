<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { PhLockSimple } from '@phosphor-icons/vue';
import { http } from '../lib/api';
import { can } from '../lib/session';
import { formatDate } from '../lib/ui';

/**
 * Leiser Hinweis im Editor: Die Seite bzw. der Datensatz steckt in einer geplanten Veröffentlichung. Bis zum Termin
 * ändern ihn nur Personen, die veröffentlichen dürfen – wer das nicht darf, erfährt es hier statt erst beim Speichern.
 */
const props = defineProps<{ kind: 'page' | 'record'; id: number }>();

interface Planned {
  name: string;
  publishAt: string;
  scheduledBy: string | null;
}
const planned = ref<Planned | null>(null);

async function load() {
  planned.value = null;
  if (can(props.kind === 'page' ? 'pages.publish' : 'records.publish')) return;
  try {
    const list = await http.get<{ name: string; publishAt: string | null; scheduledBy: string | null }[]>(`/api/admin/releases/for/${props.kind}/${props.id}`);
    const next = list.filter((r) => r.publishAt).sort((a, b) => a.publishAt!.localeCompare(b.publishAt!))[0];
    planned.value = next ? { name: next.name, publishAt: next.publishAt!, scheduledBy: next.scheduledBy } : null;
  } catch {
    // ohne Hinweis – beim Speichern sagt der Server dasselbe
  }
}
watch(() => [props.kind, props.id], load, { immediate: true });

const text = computed(() => {
  const p = planned.value;
  if (!p) return '';
  const when = formatDate(p.publishAt);
  if (props.kind === 'page') {
    return p.scheduledBy
      ? `Diese Seite ist für ${when} geplant (Veröffentlichung „${p.name}“ von ${p.scheduledBy}). Bis dahin können sie nur Personen ändern, die veröffentlichen dürfen – frag ${p.scheduledBy} oder eine andere Person mit diesem Recht.`
      : `Diese Seite ist für ${when} geplant (Veröffentlichung „${p.name}“). Bis dahin können sie nur Personen ändern, die veröffentlichen dürfen – frag eine Person mit diesem Recht.`;
  }
  return p.scheduledBy
    ? `Dieser Datensatz ist für ${when} geplant (Veröffentlichung „${p.name}“ von ${p.scheduledBy}). Bis dahin können ihn nur Personen ändern, die veröffentlichen dürfen – frag ${p.scheduledBy} oder eine andere Person mit diesem Recht.`
    : `Dieser Datensatz ist für ${when} geplant (Veröffentlichung „${p.name}“). Bis dahin können ihn nur Personen ändern, die veröffentlichen dürfen – frag eine Person mit diesem Recht.`;
});
</script>

<template>
  <p v-if="planned" class="flex items-start gap-2 rounded-[10px] bg-sunk px-4 py-3 text-[14px] text-ink-2" role="status">
    <PhLockSimple :size="16" class="mt-0.5 shrink-0 text-ink-3" />
    <span>{{ text }}</span>
  </p>
</template>
