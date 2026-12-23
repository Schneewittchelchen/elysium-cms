<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { PhHandWaving, PhWarning, PhX } from '@phosphor-icons/vue';
import { http } from '../../lib/api';
import { can } from '../../lib/session';
import { storage } from '../../lib/ui';
import { useUpdateBadge } from '../../lib/update';
import { markTourSeen, startTour, tourSeen, tourState, toursOffered } from '../../lib/tours';

/** Über den Widgets: Begrüßung mit Führung, neue Version, Proxy ohne Vertrauen */
const props = defineProps<{ editing: boolean }>();

/** Neue Version von Elysium CMS – wegklicken gilt für genau diese Version */
const update = useUpdateBadge();
const dismissedStore = storage('update-dismissed', '');
const dismissed = ref(dismissedStore.get());
const showUpdate = computed(() => update.available.value && !!update.version.value && dismissed.value !== update.version.value);
function dismissUpdate() {
  dismissed.value = update.version.value ?? '';
  dismissedStore.set(dismissed.value);
}

/**
 * Der Server sitzt hinter einem Proxy, dem er nicht vertraut (ELYSIUM_TRUST_PROXY fehlt) – dann zählen alle Besucher
 * als einer. Nur für die, die Einstellungen verwalten; wegklicken gilt bis zum nächsten Start des Servers (`since`).
 */
const proxyHint = ref<{ peer: string; since: string } | null>(null);
const proxyDismissedStore = storage('proxy-hint-dismissed', '');
const proxyDismissed = ref(proxyDismissedStore.get());
const showProxyHint = computed(() => !!proxyHint.value && proxyDismissed.value !== proxyHint.value.since);
function dismissProxyHint() {
  proxyDismissed.value = proxyHint.value?.since ?? '';
  proxyDismissedStore.set(proxyDismissed.value);
}
onMounted(async () => {
  if (!can('settings.manage')) return;
  const res = await http.get<{ proxy: { peer: string; since: string } | null }>('/api/admin/notices').catch(() => null);
  proxyHint.value = res?.proxy ?? null;
});

/** Begrüßung mit dem Angebot einer Führung – nur solange sie weder gesehen noch abgelehnt ist */
const showTour = computed(() => !props.editing && toursOffered() && !tourSeen('overview') && !tourState.active);
</script>

<template>
  <!-- Neu hier: persönliche Begrüßung mit dem Angebot, alles kurz zu zeigen – bis es angenommen oder abgelehnt ist -->
  <section v-if="showTour" class="card mb-5 flex flex-wrap items-center gap-x-5 gap-y-4 p-5 sm:p-6" aria-labelledby="welcome-title">
    <span class="grid size-12 shrink-0 place-items-center rounded-md bg-brand-soft text-brand"><PhHandWaving :size="24" weight="duotone" /></span>
    <div class="min-w-[260px] flex-1">
      <h2 id="welcome-title" class="text-[18px] font-semibold tracking-[-0.01em]">Schön, dass du da bist.</h2>
      <p class="mt-1 max-w-[640px] text-[15px] leading-relaxed text-ink-2">Sollen wir dir kurz zeigen, wo du Seiten bearbeitest, Bilder hochlädst und Hilfe findest? Das dauert etwa eine Minute.</p>
    </div>
    <div class="flex items-center gap-2">
      <button class="btn btn-primary" @click="startTour('overview')">Ja, zeig es mir</button>
      <button class="btn btn-ghost" @click="markTourSeen('overview')">Nein danke</button>
    </div>
  </section>

  <!-- Neue Version: schmale Leiste über den Widgets, wegklickbar je Version -->
  <div v-if="showUpdate" class="mb-5 flex items-center gap-3 rounded-sm border border-line bg-surface py-1.5 pr-1.5 pl-4 text-[14.5px] shadow-card">
    <span class="size-2 shrink-0 rounded-full bg-brand" />
    <p class="min-w-0 flex-1 sm:truncate">
      <span class="font-medium">{{ `Version ${update.version.value} ist da.` }}</span>
      <RouterLink to="/settings/update#neu" class="ml-2">Was ist neu?</RouterLink>
      <span class="mx-1.5 text-ink-3">·</span>
      <RouterLink to="/settings/update">Jetzt aktualisieren</RouterLink>
    </p>
    <button class="icon-btn icon-btn-sm" title="Ausblenden" aria-label="Hinweis ausblenden" @click="dismissUpdate"><PhX :size="15" /></button>
  </div>

  <!-- Proxy ohne Vertrauen: gleiche schmale Leiste, mit Warnzeichen -->
  <div v-if="showProxyHint" class="mb-5 flex items-center gap-3 rounded-sm border border-line bg-surface py-1.5 pr-1.5 pl-4 text-[14.5px] shadow-card" role="alert">
    <PhWarning :size="17" class="shrink-0 text-draft" />
    <p class="min-w-0 flex-1">
      <span class="font-medium">Die Anmelde-Bremse gilt gerade für alle Besucher gemeinsam.</span>
      Der Server läuft hinter einem Proxy, dem er nicht vertraut – wer ihn betreut, setzt ELYSIUM_TRUST_PROXY.
      <RouterLink to="/docs/betrieb" class="ml-1">Mehr dazu</RouterLink>
    </p>
    <button class="icon-btn icon-btn-sm" title="Ausblenden" aria-label="Hinweis ausblenden" @click="dismissProxyHint"><PhX :size="15" /></button>
  </div>
</template>
