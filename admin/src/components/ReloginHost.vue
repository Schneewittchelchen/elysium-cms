<script setup lang="ts">
import { ref, watch } from 'vue';
import Modal from './Modal.vue';
import { http } from '../lib/api';
import { loginUrl, session } from '../lib/session';
import { reloginState, toast } from '../lib/ui';
import { allowLeave } from '../lib/unsaved';
import type { User } from '../lib/types';

/**
 * Anmeldung abgelaufen, aber ein Editor hat ungespeicherte Änderungen: Die Seite bleibt, wie sie ist. Angemeldet
 * wird in einem neuen Tab; danach geht es hier weiter, und Speichern klappt wieder. Wer die Änderungen nicht
 * braucht, verwirft sie und kommt direkt zur Anmeldung.
 */
const SNOOZE_MS = 60_000;
const opened = ref(false);
const checking = ref(false);
const notYet = ref(false);

watch(
  () => reloginState.open,
  (open) => {
    if (!open) return;
    opened.value = false;
    notYet.value = false;
  },
);

function openLogin() {
  window.open('/admin/login', '_blank', 'noopener');
  opened.value = true;
}

async function resume() {
  checking.value = true;
  notYet.value = false;
  // /api/auth/… löst bei 401 keine weitere Abmeldung aus
  const me = await http.get<{ user: User }>('/api/auth/me').catch(() => null);
  checking.value = false;
  if (!me?.user) {
    notYet.value = true;
    return;
  }
  session.user = me.user;
  reloginState.open = false;
  toast.success('Wieder angemeldet – jetzt kannst du speichern.');
}

function discard() {
  allowLeave();
  reloginState.open = false;
  session.user = null;
  location.assign(loginUrl());
}

/** Schließen ohne Entscheidung: Seite bleibt, eine Weile wird nicht erneut gefragt */
function close() {
  reloginState.open = false;
  reloginState.snoozedUntil = Date.now() + SNOOZE_MS;
}
</script>

<template>
  <Modal :open="reloginState.open" title="Anmeldung abgelaufen" :width="460" @close="close">
    <p v-if="!opened" class="text-ink-2">
      Du bist nicht mehr angemeldet. Deine Änderungen sind noch nicht gespeichert – sie bleiben auf dieser Seite erhalten. Melde dich in einem neuen Tab an und komm dann hierher zurück, um zu speichern.
    </p>
    <p v-else class="text-ink-2">Hast du dich im neuen Tab angemeldet? Dann geht es hier weiter, und du kannst speichern.</p>
    <p v-if="notYet" class="mt-3 text-[14px] text-danger">Du bist noch nicht angemeldet.</p>
    <template #footer>
      <button class="btn btn-danger" @click="discard">Verwerfen</button>
      <button v-if="!opened" class="btn btn-primary" autofocus @click="openLogin">Neu anmelden</button>
      <button v-else class="btn btn-primary" :disabled="checking" @click="resume">Weiter bearbeiten</button>
    </template>
  </Modal>
</template>
