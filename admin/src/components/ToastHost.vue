<script setup lang="ts">
import { PhCheck, PhWarning } from '@phosphor-icons/vue';
import { toasts } from '../lib/ui';
</script>

<template>
  <div class="pointer-events-none fixed right-5 bottom-5 z-[200] flex flex-col gap-2" aria-live="polite">
    <TransitionGroup
      enter-from-class="opacity-0 translate-y-2"
      leave-to-class="opacity-0 translate-x-4"
      enter-active-class="transition duration-200 ease-snap"
      leave-active-class="transition duration-150"
    >
      <div
        v-for="t in toasts"
        :key="t.id"
        class="pointer-events-auto flex max-w-[420px] min-w-[200px] gap-2.5 border border-line bg-surface py-2 pr-4 pl-2.5 text-[14.5px] font-medium text-ink shadow-pop"
        :class="t.detail ? 'items-start rounded-[18px]' : 'items-center rounded-full'"
        role="status"
      >
        <span
          class="grid size-[22px] shrink-0 place-items-center rounded-full"
          :class="t.tone === 'error' ? 'bg-danger text-on-danger' : 'bg-brand text-on-brand'"
        >
          <PhWarning v-if="t.tone === 'error'" :size="13" weight="bold" />
          <PhCheck v-else :size="13" weight="bold" />
        </span>
        <span v-if="t.detail" class="flex min-w-0 flex-col gap-0.5">
          {{ t.message }}
          <span class="text-[13px] font-normal break-words text-ink-3">{{ t.detail }}</span>
        </span>
        <template v-else>{{ t.message }}</template>
      </div>
    </TransitionGroup>
  </div>
</template>
