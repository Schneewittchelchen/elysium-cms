<script setup lang="ts">
import { computed } from 'vue';
import { PhCalendarCheck, PhGlobeHemisphereWest, PhHash, PhTranslate, PhX } from '@phosphor-icons/vue';
import FieldWrap from '../FieldWrap.vue';
import ToggleSwitch from '../ToggleSwitch.vue';
import { can, session } from '../../lib/session';
import { formatDate } from '../../lib/ui';
import type { ElementSettings } from '../../lib/types';

const props = defineProps<{ modelValue: ElementSettings; hidden: boolean; errors: Record<string, string>; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: ElementSettings]; toggleHidden: [] }>();

const set = (patch: Partial<ElementSettings>) => emit('update:modelValue', { ...props.modelValue, ...patch });

/** ISO ⇄ Wert für <input type="datetime-local"> (lokale Zeit) */
function toLocal(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

const envs = computed(() => props.modelValue.environments ?? []);
function toggleEnv(name: string) {
  const next = envs.value.includes(name) ? envs.value.filter((e) => e !== name) : [...envs.value, name];
  set({ environments: next });
}

const langs = computed(() => props.modelValue.languages ?? []);
function toggleLang(code: string) {
  const next = langs.value.includes(code) ? langs.value.filter((c) => c !== code) : [...langs.value, code];
  // Alle angewählt heißt dasselbe wie „Alle Sprachen“ – auch für Sprachen, die später dazukommen
  set({ languages: next.length === session.languages.length ? [] : next });
}

const scheduleText = computed(() => {
  const { visibleFrom: from, visibleUntil: until } = props.modelValue;
  const now = Date.now();
  if (!from && !until) return 'Immer sichtbar, sobald die Seite live ist.';
  if (until && Date.parse(until) <= now) return `Abgelaufen seit ${formatDate(until)} – wird nicht mehr ausgeliefert.`;
  if (from && Date.parse(from) > now) return `Geplant: erscheint am ${formatDate(from)}${until ? ` und verschwindet am ${formatDate(until)}` : ''}.`;
  if (until) return `Sichtbar bis ${formatDate(until)}.`;
  return `Sichtbar seit ${formatDate(from)}.`;
});
</script>

<template>
  <fieldset class="flex flex-col divide-y divide-line" :disabled="disabled">
    <!-- Sichtbarkeit -->
    <section class="grid gap-4 px-4 py-5 sm:px-7 sm:py-6 grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)]">
      <div>
        <h3>Sichtbarkeit</h3>
        <p class="mt-1 text-[13.5px] text-ink-3">Versteckte Elemente bleiben gespeichert, werden aber nicht ausgeliefert.</p>
      </div>
      <ToggleSwitch :model-value="!hidden" :disabled="disabled" @update:model-value="emit('toggleHidden')">
        {{ hidden ? 'Versteckt' : 'Sichtbar' }}
      </ToggleSwitch>
    </section>

    <!-- Zeitraum -->
    <section class="grid gap-4 px-4 py-5 sm:px-7 sm:py-6 grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)]">
      <div>
        <h3 class="flex items-center gap-1.5"><PhCalendarCheck :size="16" class="text-ink-3" /> Zeitraum</h3>
        <p class="mt-1 text-[13.5px] text-ink-3">Automatisch ein- und ausblenden – z. B. für Aktionen.</p>
      </div>
      <div class="flex flex-col gap-3">
        <div class="grid gap-4 grid-cols-1 sm:grid-cols-2">
          <FieldWrap label="Sichtbar ab" :error="errors['settings.visibleFrom']">
            <div class="flex gap-1.5">
              <input
                type="datetime-local"
                class="input"
                :value="toLocal(modelValue.visibleFrom)"
                @change="set({ visibleFrom: fromLocal(($event.target as HTMLInputElement).value) })"
              />
              <button v-if="modelValue.visibleFrom" type="button" class="icon-btn" title="Entfernen" @click="set({ visibleFrom: null })"><PhX :size="15" /></button>
            </div>
          </FieldWrap>
          <FieldWrap label="Sichtbar bis" :error="errors['settings.visibleUntil'] || errors.settings">
            <div class="flex gap-1.5">
              <input
                type="datetime-local"
                class="input"
                :value="toLocal(modelValue.visibleUntil)"
                @change="set({ visibleUntil: fromLocal(($event.target as HTMLInputElement).value) })"
              />
              <button v-if="modelValue.visibleUntil" type="button" class="icon-btn" title="Entfernen" @click="set({ visibleUntil: null })"><PhX :size="15" /></button>
            </div>
          </FieldWrap>
        </div>
        <p class="text-[13.5px] text-ink-2">{{ scheduleText }}</p>
      </div>
    </section>

    <!-- Sprachen -->
    <section v-if="session.languages.length > 1" class="grid gap-4 px-4 py-5 sm:px-7 sm:py-6 grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)]">
      <div>
        <h3 class="flex items-center gap-1.5"><PhTranslate :size="16" class="text-ink-3" /> Sprachen</h3>
        <p class="mt-1 text-[13.5px] text-ink-3">Nur in bestimmten Sprachen zeigen – z. B. wenn etwas in einem Land nicht erscheinen darf.</p>
      </div>
      <div class="flex flex-col gap-3">
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="inline-flex h-9 items-center gap-2 rounded-[8px] border px-3.5 text-[14px] font-medium transition-colors"
            :class="langs.length === 0 ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
            @click="set({ languages: [] })"
          >
            Alle Sprachen
          </button>
          <button
            v-for="l in session.languages"
            :key="l.code"
            type="button"
            class="inline-flex h-9 items-center gap-2 rounded-[8px] border px-3.5 text-[14px] font-medium transition-colors"
            :class="langs.includes(l.code) ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
            :aria-pressed="langs.includes(l.code)"
            @click="toggleLang(l.code)"
          >
            <span class="size-2 rounded-full" :class="langs.includes(l.code) ? 'bg-brand' : 'bg-line-strong'" />
            {{ l.name }}
          </button>
        </div>
        <p class="text-[13.5px] text-ink-2">
          {{ langs.length ? `Erscheint nur in: ${session.languages.filter((l) => langs.includes(l.code)).map((l) => l.name).join(', ')}.` : 'Erscheint in allen Sprachen.' }}
        </p>
        <p v-if="errors['settings.languages']" class="text-xs text-danger">{{ errors['settings.languages'] }}</p>
      </div>
    </section>

    <!-- Umgebungen -->
    <section class="grid gap-4 px-4 py-5 sm:px-7 sm:py-6 grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)]">
      <div>
        <h3 class="flex items-center gap-1.5"><PhGlobeHemisphereWest :size="16" class="text-ink-3" /> Umgebungen</h3>
        <p class="mt-1 text-[13.5px] text-ink-3">Nur in bestimmten Frontends zeigen – z. B. erst auf Staging testen.</p>
      </div>
      <div v-if="session.frontends.length" class="flex flex-col gap-3">
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="inline-flex h-9 items-center gap-2 rounded-[8px] border px-3.5 text-[14px] font-medium transition-colors"
            :class="envs.length === 0 ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
            @click="set({ environments: [] })"
          >
            Überall
          </button>
          <button
            v-for="f in session.frontends"
            :key="f.name"
            type="button"
            class="inline-flex h-9 items-center gap-2 rounded-[8px] border px-3.5 text-[14px] font-medium transition-colors"
            :class="envs.includes(f.name) ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong text-ink-2 hover:border-ink-3'"
            :aria-pressed="envs.includes(f.name)"
            @click="toggleEnv(f.name)"
          >
            <span class="size-2 rounded-full" :class="envs.includes(f.name) ? 'bg-brand' : 'bg-line-strong'" />
            {{ f.name }}
          </button>
        </div>
        <p class="text-[13px] leading-relaxed text-ink-3">
          Beschränkte Elemente bekommt nur ein Frontend, das sich ausweist:
          <code class="rounded-xs bg-sunk px-1">?env=Staging</code> oder Header <code class="rounded-xs bg-sunk px-1">X-Elysium-Env: Staging</code>.
        </p>
        <p v-if="errors['settings.environments'] || errors._" class="text-xs text-danger">{{ errors['settings.environments'] || errors._ }}</p>
      </div>
      <p v-else class="text-[14px] text-ink-3">
        Noch keine Frontends hinterlegt.
        <RouterLink v-if="can('settings.manage')" to="/settings">Unter Einstellungen → Frontends anlegen</RouterLink>
      </p>
    </section>

    <!-- Sprungmarke -->
    <section class="grid gap-4 px-4 py-5 sm:px-7 sm:py-6 grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)]">
      <div>
        <h3 class="flex items-center gap-1.5"><PhHash :size="16" class="text-ink-3" /> Sprungmarke</h3>
        <p class="mt-1 text-[13.5px] text-ink-3">Für Links wie <code>/seite#kontakt</code>. Kommt im JSON als <code>anchor</code>.</p>
      </div>
      <FieldWrap :error="errors['settings.anchor']">
        <div class="flex max-w-[360px]">
          <span class="addon">#</span>
          <input
            class="input input-mono rounded-l-none"
            placeholder="z. B. kontakt"
            :value="modelValue.anchor ?? ''"
            @input="set({ anchor: ($event.target as HTMLInputElement).value.trim().toLowerCase() || undefined })"
          />
        </div>
      </FieldWrap>
    </section>
  </fieldset>
</template>
