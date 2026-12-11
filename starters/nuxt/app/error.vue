<script setup lang="ts">
const props = defineProps<{ error: { statusCode: number; statusMessage?: string } }>();
useHead({ title: `${props.error.statusCode} – ${props.error.statusMessage ?? 'Fehler'}` });
</script>

<template>
  <div class="error-page">
    <p class="error-code">{{ error.statusCode }}</p>
    <h1>{{ error.statusCode === 404 ? 'Diese Seite gibt es nicht.' : 'Etwas ist schiefgelaufen.' }}</h1>
    <button class="btn" @click="clearError({ redirect: '/' })">Zur Startseite</button>
  </div>
</template>
