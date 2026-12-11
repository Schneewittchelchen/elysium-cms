<script setup lang="ts">
import { computed, onMounted, ref, useAttrs, useId } from 'vue';
import { submitForm, type FormField } from '@/elysium/core';
import { useElysiumConfig, useElysiumState } from '@/composables/elysium';
import type { FormularData } from '@/types/elysium';

/**
 * Element „Formular“ (Extension „Formulare“). Die Felder stellt die Redaktion im Backend zusammen; abgeschickt wird
 * direkt an das CMS. Geprüft wird dort auf dem Server – Fehlermeldungen je Feld kommen von dort zurück.
 * Felder, Knopf und Meldung des gewählten Formulars liefert das CMS oben in den Daten des Elements mit.
 */
const props = defineProps<{
  data: FormularData & { fields?: FormField[]; submitLabel?: string | null; success?: string | null };
  fp?: string;
}>();

const elementId = useAttrs()['data-elysium-element'] as number | string | undefined;
const config = useElysiumConfig();
const page = useElysiumState();
const uid = useId();
const fields = computed(() => props.data.fields ?? []);

const values = ref<(string | boolean)[]>(fields.value.map((f) => (f.type === 'checkbox' ? false : '')));
/** Unsichtbares Feld gegen Spam: Menschen lassen es leer */
const website = ref('');
const errors = ref<Record<number, string>>({});
const state = ref<'idle' | 'sending' | 'done' | 'failed'>('idle');
const message = ref('');
let startedAt = Date.now();
onMounted(() => (startedAt = Date.now()));

async function submit() {
  if (state.value === 'sending') return;
  // Verschachtelt (z. B. in Spalten) hat das Element keine eigene ID – dann kann das CMS die Einsendung nicht zuordnen
  if (elementId === undefined) {
    message.value = 'Dieses Formular kann hier nicht abgeschickt werden – bitte direkt auf der Seite einfügen, nicht in Spalten.';
    state.value = 'failed';
    return;
  }
  state.value = 'sending';
  errors.value = {};
  message.value = '';
  const result = await submitForm(config, elementId, { values: values.value, website: website.value, elapsedMs: Date.now() - startedAt, lang: page.value?.page.lang });
  message.value = result.message;
  if (!result.ok) errors.value = result.fields;
  state.value = result.ok ? 'done' : 'failed';
}
</script>

<template>
  <section class="container form-block">
    <div class="form-intro">
      <h2 v-if="data.headline" :data-elysium-field="`${fp ?? ''}headline`">{{ data.headline }}</h2>
      <p v-if="data.intro" :data-elysium-field="`${fp ?? ''}intro`">{{ data.intro }}</p>
    </div>

    <p v-if="state === 'done'" class="form-done" role="status">{{ message }}</p>

    <form v-else class="form" novalidate @submit.prevent="submit">
      <div v-for="(field, i) in fields" :key="field._uid ?? i" class="form-field" :class="{ wide: field.type === 'textarea' || field.type === 'checkbox', invalid: errors[i] }">
        <label v-if="field.type === 'checkbox'" class="form-check">
          <input v-model="values[i]" type="checkbox" :aria-invalid="!!errors[i]" :aria-describedby="errors[i] ? `${uid}-e${i}` : undefined" />
          <span>{{ field.label }}<span v-if="field.required" class="req" aria-hidden="true"> *</span></span>
        </label>
        <template v-else>
          <label :for="`${uid}-f${i}`">{{ field.label }}<span v-if="field.required" class="req" aria-hidden="true"> *</span></label>
          <textarea
            v-if="field.type === 'textarea'"
            :id="`${uid}-f${i}`"
            v-model="values[i] as string"
            rows="5"
            :required="!!field.required"
            :aria-invalid="!!errors[i]"
            :aria-describedby="errors[i] ? `${uid}-e${i}` : undefined"
          />
          <input
            v-else
            :id="`${uid}-f${i}`"
            v-model="values[i] as string"
            :type="field.type ?? 'text'"
            :autocomplete="field.type === 'email' ? 'email' : field.type === 'tel' ? 'tel' : undefined"
            :required="!!field.required"
            :aria-invalid="!!errors[i]"
            :aria-describedby="errors[i] ? `${uid}-e${i}` : undefined"
          />
        </template>
        <p v-if="errors[i]" :id="`${uid}-e${i}`" class="form-error">{{ errors[i] }}</p>
      </div>

      <!-- Für Menschen unsichtbar; Automaten füllen es aus und verraten sich damit -->
      <div class="form-trap" aria-hidden="true">
        <label :for="`${uid}-w`">Website</label>
        <input :id="`${uid}-w`" v-model="website" type="text" tabindex="-1" autocomplete="off" />
      </div>

      <div class="form-foot wide">
        <button class="btn" type="submit" :disabled="state === 'sending'">{{ state === 'sending' ? 'Wird gesendet …' : data.submitLabel || 'Absenden' }}</button>
        <p v-if="state === 'failed' && message" class="form-error" role="alert">{{ message }}</p>
      </div>
    </form>
  </section>
</template>
