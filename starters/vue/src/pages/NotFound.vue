<script setup lang="ts">
import { useRouter } from 'vue-router';
import { useHead } from '@/composables/head';

/**
 * Fehlerseite: 404, wenn das CMS die Adresse nicht kennt, 503, wenn das CMS gerade nicht erreichbar ist.
 * Die App läuft nur im Browser – einen echten Statuscode kann sie nicht senden. Damit Suchmaschinen die Seite
 * trotzdem nicht aufnehmen, steht hier „noindex“.
 */
const props = withDefaults(defineProps<{ status?: number }>(), { status: 404 });
const router = useRouter();
useHead(() => ({
  title: props.status === 404 ? '404 – Seite nicht gefunden' : `${props.status} – Fehler`,
  meta: [{ name: 'robots', content: 'noindex' }],
}));
</script>

<template>
  <div class="error-page">
    <p class="error-code">{{ status }}</p>
    <h1>{{ status === 404 ? 'Diese Seite gibt es nicht.' : 'Etwas ist schiefgelaufen.' }}</h1>
    <button class="btn" @click="router.push('/')">Zur Startseite</button>
  </div>
</template>
