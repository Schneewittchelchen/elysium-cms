<script setup lang="ts">
import { computed, reactive } from 'vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import FieldWrap from '../components/FieldWrap.vue';
import SecurityPanel from '../components/SecurityPanel.vue';
import ToggleSwitch from '../components/ToggleSwitch.vue';
import { errorMessage, fieldErrors, http } from '../lib/api';
import { loadSession, session } from '../lib/session';
import { toast } from '../lib/ui';
import { UI_LANGUAGES, applyUiLanguage, uiLanguage } from '../lib/i18n';
import { PhCheckCircle } from '@phosphor-icons/vue';
import { availableTours, setToursOffered, startTour, tourSeen, toursOffered } from '../lib/tours';

const profile = reactive({ name: session.user?.name ?? '', email: session.user?.email ?? '', language: session.user?.uiLanguage ?? uiLanguage, password: '', errors: {} as Record<string, string>, busy: false });
/** Die E-Mail-Adresse ist der Anmeldename – sie zu ändern braucht das aktuelle Passwort */
const emailChanged = computed(() => profile.email.trim().toLowerCase() !== (session.user?.email ?? '').toLowerCase());
const pw = reactive({ current: '', next: '', confirm: '', errors: {} as Record<string, string>, busy: false });

async function saveProfile() {
  profile.busy = true;
  profile.errors = {};
  try {
    await http.patch('/api/auth/me', { name: profile.name, email: profile.email, uiLanguage: profile.language, currentPassword: emailChanged.value ? profile.password : undefined });
    profile.password = '';
    // Andere Sprache gewählt: Die Oberfläche lädt neu und erscheint in der neuen Sprache
    applyUiLanguage(profile.language);
    await loadSession(true);
    toast.success('Profil gespeichert');
  } catch (err) {
    profile.errors = fieldErrors(err);
    toast.error(errorMessage(err));
  } finally {
    profile.busy = false;
  }
}

async function changePassword() {
  pw.errors = {};
  if (pw.next !== pw.confirm) {
    pw.errors = { confirm: 'Die Passwörter stimmen nicht überein' };
    return;
  }
  pw.busy = true;
  try {
    const res = await http.post<{ revokedTokens?: number }>('/api/auth/password', { currentPassword: pw.current, newPassword: pw.next });
    Object.assign(pw, { current: '', next: '', confirm: '' });
    // Agent- und Preview-Tokens enden mit dem alten Passwort (Delivery-Tokens bleiben)
    if (res.revokedTokens) toast.success(`Passwort geändert – andere Sitzungen wurden abgemeldet und deine Agent- und Preview-Tokens widerrufen (${res.revokedTokens}). Für die Entwurfsvorschau deiner Website brauchst du einen neuen Preview-Token.`);
    else toast.success('Passwort geändert – andere Sitzungen wurden abgemeldet');
  } catch (err) {
    const fields = fieldErrors(err);
    pw.errors = { current: fields.currentPassword ?? '', next: fields.newPassword ?? '' };
    toast.error(errorMessage(err));
  } finally {
    pw.busy = false;
  }
}
</script>

<template>
  <ViewFrame width="narrow">
    <PageHeader title="Mein Konto" :description="`Angemeldet als ${session.user?.roles.map((r) => r.name).join(', ')}`" />

    <div class="flex flex-col gap-6">
      <form class="card" @submit.prevent="saveProfile">
        <header class="border-b border-line px-6 py-4"><h2 class="text-[15px]">Profil</h2></header>
        <div class="grid gap-5 p-6 grid-cols-1 sm:grid-cols-2">
          <FieldWrap label="Name" :error="profile.errors.name"><input v-model="profile.name" class="input" autocomplete="name" /></FieldWrap>
          <FieldWrap label="E-Mail" :error="profile.errors.email"><input v-model="profile.email" class="input" type="email" autocomplete="email" /></FieldWrap>
          <FieldWrap label="Sprache der Oberfläche" hint="Gilt nur für dich – andere Benutzer wählen ihre eigene." for="ui-language">
            <select id="ui-language" v-model="profile.language" class="select">
              <option v-for="l in UI_LANGUAGES" :key="l.code" :value="l.code" translate="no">{{ l.name }}</option>
            </select>
          </FieldWrap>
          <FieldWrap v-if="emailChanged" label="Aktuelles Passwort" hint="Mit der E-Mail-Adresse meldest du dich an – deshalb zur Sicherheit dein Passwort.">
            <input v-model="profile.password" class="input" type="password" autocomplete="current-password" required />
          </FieldWrap>
        </div>
        <footer class="flex justify-end border-t border-line px-6 py-3"><button class="btn btn-primary" :disabled="profile.busy">Speichern</button></footer>
      </form>

      <form class="card" @submit.prevent="changePassword">
        <header class="border-b border-line px-6 py-4"><h2 class="text-[15px]">Passwort ändern</h2></header>
        <div class="flex flex-col gap-5 p-6">
          <FieldWrap label="Aktuelles Passwort" :error="pw.errors.current">
            <input v-model="pw.current" class="input max-w-[320px]" type="password" autocomplete="current-password" />
          </FieldWrap>
          <div class="grid gap-5 grid-cols-1 sm:grid-cols-2">
            <FieldWrap label="Neues Passwort" hint="Mindestens 10 Zeichen." :error="pw.errors.next">
              <input v-model="pw.next" class="input" type="password" autocomplete="new-password" />
            </FieldWrap>
            <FieldWrap label="Passwort wiederholen" :error="pw.errors.confirm">
              <input v-model="pw.confirm" class="input" type="password" autocomplete="new-password" />
            </FieldWrap>
          </div>
        </div>
        <footer class="flex justify-end border-t border-line px-6 py-3">
          <button class="btn btn-primary" :disabled="pw.busy || !pw.current || !pw.next">Passwort ändern</button>
        </footer>
      </form>

      <section class="card">
        <header class="border-b border-line px-6 py-4"><h2 class="text-[15px]">Führungen</h2></header>
        <div class="p-6">
          <ToggleSwitch
            :model-value="toursOffered()"
            label="Führungen anbieten"
            description="Beim ersten Besuch eines Bereichs wird dir eine kurze Führung angeboten."
            @update:model-value="setToursOffered"
          />
        </div>
        <!-- Jede Führung lässt sich hier jederzeit ansehen – auch noch einmal -->
        <ul class="border-t border-line px-6 py-3">
          <li v-for="tour in availableTours()" :key="tour.id" class="flex items-center gap-4 py-2.5">
            <div class="min-w-0 flex-1">
              <p class="flex items-center gap-1.5 text-[14.5px] font-medium">
                {{ tour.name }}
                <PhCheckCircle v-if="tourSeen(tour.id)" :size="16" weight="fill" class="shrink-0 text-published" role="img" aria-label="Schon gesehen" />
              </p>
              <p class="text-[13.5px] text-ink-3">{{ tour.about }}</p>
            </div>
            <button type="button" class="btn btn-sm" @click="startTour(tour.id)">Ansehen</button>
          </li>
        </ul>
      </section>

      <SecurityPanel />
    </div>
  </ViewFrame>
</template>
