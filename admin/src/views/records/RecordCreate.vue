<script setup lang="ts">
import { onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { errorMessage, http } from '../../lib/api';
import { invalidateRecords } from '../../lib/stores';
import { toast } from '../../lib/ui';
import type { RecordItem } from '../../lib/types';

/** Legt einen leeren Eintrag an und öffnet ihn – die Adresse ersetzt sich dabei selbst (Zurück führt dorthin, woher man kam) */
const route = useRoute();
const router = useRouter();

onMounted(async () => {
  const type = route.params.type as string;
  try {
    const rec = await http.post<RecordItem>('/api/admin/records', { type });
    invalidateRecords(type);
    await router.replace(`/records/${type}/${rec.id}`);
  } catch (err) {
    toast.error(errorMessage(err));
    await router.replace(`/records/${type}`);
  }
});
</script>

<template>
  <div class="mx-auto max-w-[860px] px-4 pt-6 sm:px-12 sm:pt-12">
    <div class="h-9 w-80 animate-pulse rounded-sm bg-sunk" />
    <div class="mt-8 h-60 animate-pulse rounded-md bg-sunk" />
  </div>
</template>
