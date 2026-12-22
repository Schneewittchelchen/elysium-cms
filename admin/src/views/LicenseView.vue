<script setup lang="ts">
import { PhCheck, PhX } from '@phosphor-icons/vue';
import ViewFrame from '../components/ViewFrame.vue';
import PageHeader from '../components/PageHeader.vue';
import licenseText from '../../../LICENSE?raw';
import { session } from '../lib/session';

/** Lizenz von Elysium CMS (MIT) – in einem Satz, im Wortlaut, und was an fremder Software mitgeliefert wird */
const allowed = ['Benutzen – privat und geschäftlich', 'Ändern und erweitern', 'Weitergeben und verkaufen', 'In eigene Projekte einbauen'];
const conditions = [
  { text: 'Der Lizenztext und der Hinweis auf die Urheber bleiben erhalten.', excluded: false },
  { text: 'Keine Gewähr: Die Software kommt, wie sie ist – ohne Haftung der Urheber.', excluded: true },
];

/** Was mitgeliefert wird und unter welcher Lizenz es steht (direkte Abhängigkeiten von Server und Oberfläche) */
const thirdParty: { name: string; use: string; license: string }[] = [
  { name: 'Fastify und Plugins', use: 'Webserver', license: 'MIT' },
  { name: 'better-sqlite3', use: 'Datenbank', license: 'MIT' },
  { name: 'sharp', use: 'Bilder verkleinern und umwandeln', license: 'Apache-2.0' },
  { name: 'zod', use: 'Eingaben prüfen', license: 'MIT' },
  { name: 'image-size', use: 'Bildmaße lesen', license: 'MIT' },
  { name: 'tsx', use: 'TypeScript ausführen', license: 'MIT' },
  { name: '@clack/prompts', use: 'Installation im Terminal', license: 'MIT' },
  { name: '@anthropic-ai/sdk', use: 'Seiten-Assistent und Hilfs-Assistent (Extension)', license: 'Apache-2.0' },
  { name: 'Vue und Vue Router', use: 'Oberfläche', license: 'MIT' },
  { name: 'Tailwind CSS', use: 'Gestaltung', license: 'MIT' },
  { name: 'Tiptap', use: 'Rich-Text-Editor', license: 'MIT' },
  { name: 'Phosphor Icons', use: 'Symbole', license: 'MIT' },
  { name: 'Geist und Geist Mono', use: 'Schriften', license: 'OFL-1.1' },
  { name: 'uqr', use: 'QR-Code für die Authenticator-App', license: 'MIT' },
];
</script>

<template>
  <ViewFrame width="narrow">
    <PageHeader title="Lizenz" :description="`Elysium CMS${session.version ? ` ${session.version}` : ''} ist freie Software unter der MIT-Lizenz.`" />

    <div class="flex flex-col gap-6">
      <section class="card px-4 py-5 sm:px-6">
        <h2 class="text-[17px]">In einem Satz</h2>
        <p class="mt-1 text-[15px] leading-relaxed text-ink-2">Du darfst mit Elysium CMS praktisch alles tun – solange der Lizenztext dabei bleibt.</p>
        <div class="mt-4 grid gap-5 grid-cols-1 sm:grid-cols-2">
          <div>
            <p class="text-[12.5px] font-semibold tracking-wide text-ink-3 uppercase">Erlaubt</p>
            <ul class="mt-2 flex flex-col gap-1.5">
              <li v-for="a in allowed" :key="a" class="flex gap-2 text-[15px] text-ink-2"><PhCheck :size="17" weight="bold" class="mt-0.5 shrink-0 text-brand" /> {{ a }}</li>
            </ul>
          </div>
          <div>
            <p class="text-[12.5px] font-semibold tracking-wide text-ink-3 uppercase">Bedingungen</p>
            <ul class="mt-2 flex flex-col gap-1.5">
              <li v-for="c in conditions" :key="c.text" class="flex gap-2 text-[15px] leading-snug text-ink-2"><PhX v-if="c.excluded" :size="17" weight="bold" class="mt-0.5 shrink-0 text-ink-3" /><PhCheck v-else :size="17" weight="bold" class="mt-0.5 shrink-0 text-ink-3" /> {{ c.text }}</li>
            </ul>
          </div>
        </div>
        <p class="mt-4 text-[13.5px] text-ink-3">Diese Zusammenfassung ersetzt den Lizenztext nicht – verbindlich ist der Wortlaut unten.</p>
      </section>

      <section class="card px-4 py-5 sm:px-6">
        <h2 class="text-[17px]">Wortlaut</h2>
        <pre class="mt-3 rounded-md bg-sunk px-4 py-4 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap text-ink-2">{{ licenseText }}</pre>
      </section>

      <section class="card overflow-hidden">
        <header class="px-6 pt-5 pb-3">
          <h2 class="text-[17px]">Mitgelieferte Software</h2>
          <p class="mt-1 text-[15px] text-ink-3">Elysium CMS baut auf freier Software auf. Ihre Lizenzen gelten für den jeweiligen Teil weiter.</p>
        </header>
        <table class="table table-stack">
          <thead>
            <tr><th>Software</th><th>Wofür</th><th>Lizenz</th></tr>
          </thead>
          <tbody>
            <tr v-for="t in thirdParty" :key="t.name">
              <td class="font-medium">{{ t.name }}</td>
              <td class="text-ink-2">{{ t.use }}</td>
              <td><span class="badge badge-mono">{{ t.license }}</span></td>
            </tr>
          </tbody>
        </table>
        <p class="border-t border-line px-6 py-3 text-[13.5px] text-ink-3">Aufgeführt sind die direkt eingebundenen Pakete; deren eigene Abhängigkeiten stehen in der <code class="font-mono">package-lock.json</code>.</p>
      </section>
    </div>
  </ViewFrame>
</template>
