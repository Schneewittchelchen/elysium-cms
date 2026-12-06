<script setup lang="ts">
import ToastHost from './components/ToastHost.vue';
import ConfirmHost from './components/ConfirmHost.vue';
import ReloginHost from './components/ReloginHost.vue';
</script>

<template>
  <!-- Farbverlauf für KI-Symbole (svg.ai-icon). Phosphor-Symbole zeichnen auf 256 × 256. -->
  <svg width="0" height="0" class="absolute" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="ai-gradient" gradientUnits="userSpaceOnUse" x1="16" y1="40" x2="240" y2="216">
        <stop offset="0" stop-color="#f08a4b" />
        <stop offset="0.34" stop-color="#e0679a" />
        <stop offset="0.67" stop-color="#9a6fe0" />
        <stop offset="1" stop-color="#5b8fe8" />
      </linearGradient>
    </defs>
  </svg>
  <RouterView />
  <ToastHost />
  <ConfirmHost />
  <ReloginHost />
</template>
