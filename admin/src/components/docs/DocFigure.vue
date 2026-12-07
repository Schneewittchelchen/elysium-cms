<script setup lang="ts">
import { PhArrowDown, PhArrowRight, PhArrowUp, PhArrowsLeftRight, PhCopySimple, PhEye, PhFile, PhFolder, PhHouse, PhLinkSimple, PhPlus, PhRocketLaunch, PhSliders, PhTrash } from '@phosphor-icons/vue';
import type { FigureName } from '../../lib/docs';

/** Schaubilder der Dokumentation – gezeichnet statt fotografiert: Sie passen sich hellem und dunklem Design an und veralten nicht. */
defineProps<{ name: FigureName }>();
const chip = 'rounded-[5px] bg-ink px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap text-paper';
const box = 'rounded-[10px] border border-line bg-surface';
</script>

<template>
  <figure class="mt-4 overflow-x-auto rounded-md border border-line bg-sunk/50 px-5 py-6">
    <!-- Seitenbaum → Seite → Elemente -->
    <div v-if="name === 'structure'" class="mx-auto flex w-max items-center gap-5">
      <div :class="box" class="w-[190px] p-2 text-[13px]">
        <p class="flex items-center gap-2 px-2 py-1 text-ink-2"><PhHouse :size="14" /> Startseite</p>
        <p class="ml-4 flex items-center gap-2 rounded-[7px] bg-brand-softer px-2 py-1 font-medium text-brand"><PhFile :size="14" /> Produkte</p>
        <p class="ml-4 flex items-center gap-2 px-2 py-1 text-ink-2"><PhFile :size="14" /> Über uns</p>
        <p class="ml-4 flex items-center gap-2 px-2 py-1 text-ink-3"><PhFolder :size="14" /> Ablage</p>
      </div>
      <PhArrowRight :size="20" class="shrink-0 text-ink-3" />
      <div :class="box" class="flex w-[220px] flex-col gap-1.5 p-2.5">
        <p class="px-1 text-[12px] font-medium text-ink-3">Seite „Produkte“</p>
        <p class="grid h-14 place-items-center rounded-[7px] bg-brand-soft text-[13px] font-medium text-brand">Hero</p>
        <p class="grid h-9 place-items-center rounded-[7px] bg-sunk text-[13px] text-ink-2">Text</p>
        <p class="grid h-9 place-items-center rounded-[7px] bg-sunk text-[13px] text-ink-2">FAQ</p>
      </div>
      <p class="w-[130px] text-[13px] leading-snug text-ink-3">Jeder Kasten ist ein <strong class="font-semibold text-ink-2">Element</strong> – du kannst sie einfügen, sortieren, löschen.</p>
    </div>

    <!-- Arbeitsstand → Veröffentlichen → Live -->
    <div v-else-if="name === 'publish'" class="mx-auto flex w-max items-center gap-3">
      <div :class="box" class="w-[170px] px-4 py-3">
        <p class="text-[14px] font-semibold">Arbeitsstand</p>
        <p class="mt-0.5 text-[12.5px] leading-snug text-ink-3">was du speicherst – nur im Backend zu sehen</p>
      </div>
      <PhArrowRight :size="18" class="shrink-0 text-ink-3" />
      <span class="inline-flex h-9 items-center gap-1.5 rounded-sm bg-brand px-3 text-[13.5px] font-medium whitespace-nowrap text-on-brand"><PhRocketLaunch :size="14" weight="fill" /> Veröffentlichen</span>
      <PhArrowRight :size="18" class="shrink-0 text-ink-3" />
      <div class="w-[170px] rounded-[10px] border border-brand bg-brand-softer px-4 py-3">
        <p class="flex items-center gap-1.5 text-[14px] font-semibold text-brand"><PhEye :size="15" /> Live</p>
        <p class="mt-0.5 text-[12.5px] leading-snug text-ink-2">das sehen Besucher</p>
      </div>
    </div>

    <!-- Visuell bearbeiten: Rahmen, „+“, Leiste, Popup am Button -->
    <div v-else-if="name === 'visual'" class="mx-auto w-max">
      <div :class="box" class="relative w-[470px] px-6 pt-10 pb-16">
        <div class="relative rounded-[6px] p-4 outline-2 outline-offset-4 outline-brand">
          <span class="absolute -top-[13px] left-1/2 grid size-[22px] -translate-x-1/2 place-items-center rounded-full bg-brand text-on-brand"><PhPlus :size="12" weight="bold" /></span>
          <span class="absolute -bottom-[13px] left-1/2 grid size-[22px] -translate-x-1/2 place-items-center rounded-full bg-brand text-on-brand"><PhPlus :size="12" weight="bold" /></span>
          <span class="absolute -top-[36px] right-0 flex items-center gap-2 rounded-[9px] bg-[#18181b] px-2.5 py-1.5 text-[11.5px] font-medium text-white">
            <PhSliders :size="13" /> Felder <PhArrowUp :size="13" /><PhArrowDown :size="13" /><PhCopySimple :size="13" /><PhTrash :size="13" />
          </span>
          <p class="w-max rounded-[4px] bg-brand-softer px-1 text-[19px] font-semibold tracking-[-0.02em] ring-2 ring-brand">Schluss mit Maske.</p>
          <p class="mt-2 h-2 w-[80%] rounded-full bg-sunk" />
          <p class="mt-1.5 h-2 w-[60%] rounded-full bg-sunk" />
          <span class="mt-4 inline-flex h-8 items-center rounded-full bg-ink px-4 text-[12.5px] font-medium text-paper">Leistungen entdecken</span>
        </div>
        <div class="absolute bottom-3 left-[44px] flex items-center gap-2 rounded-[10px] border border-line bg-paper px-3 py-2 text-[12px] shadow-pop">
          <PhLinkSimple :size="13" class="text-ink-3" /> <span class="font-medium">Button-Link</span> <span class="rounded-[5px] bg-sunk px-1.5 py-0.5 font-mono text-[11px] text-ink-2">/leistungen</span>
        </div>
      </div>
      <div class="mt-3 grid w-[470px] grid-cols-3 gap-3 text-[12.5px] leading-snug text-ink-3">
        <p><strong class="font-semibold text-ink-2">Text</strong> anklicken und tippen</p>
        <p><strong class="font-semibold text-ink-2">Button</strong> anklicken: Link-Ziel daneben</p>
        <p><strong class="font-semibold text-ink-2">+</strong> fügt ein Element ein</p>
      </div>
    </div>

    <!-- Backend → JSON → Frontend → Besucher -->
    <div v-else-if="name === 'headless'" class="mx-auto w-max">
      <div class="flex items-center gap-3">
        <div class="w-[150px] rounded-[10px] border border-brand bg-brand-softer px-4 py-3">
          <p class="text-[14px] font-semibold text-brand">Elysium CMS</p>
          <p class="mt-0.5 text-[12.5px] leading-snug text-ink-2">Inhalte, Rechte, Versionen</p>
        </div>
        <div class="flex flex-col items-center gap-1"><span :class="chip">JSON</span><PhArrowRight :size="18" class="text-ink-3" /></div>
        <div :class="box" class="w-[150px] px-4 py-3">
          <p class="text-[14px] font-semibold">Dein Frontend</p>
          <p class="mt-0.5 text-[12.5px] leading-snug text-ink-3">Design, HTML, Technik deiner Wahl</p>
        </div>
        <div class="flex flex-col items-center gap-1"><span :class="chip">HTML</span><PhArrowRight :size="18" class="text-ink-3" /></div>
        <div :class="box" class="w-[110px] px-4 py-3">
          <p class="text-[14px] font-semibold">Besucher</p>
          <p class="mt-0.5 text-[12.5px] leading-snug text-ink-3">sehen die Website</p>
        </div>
      </div>
      <p class="mt-4 flex w-[326px] items-center justify-center gap-2 rounded-[8px] border border-dashed border-line-strong px-3 py-1.5 text-[12.5px] text-ink-3">
        <PhArrowsLeftRight :size="14" /> Bridge – nur im Editor, für „Visuell bearbeiten“
      </p>
    </div>

    <!-- Woran ein Element erkannt wird -->
    <div v-else-if="name === 'marker'" class="mx-auto w-max">
      <div :class="box" class="flex w-[470px] flex-col gap-3 p-3">
        <p class="rounded-[6px] bg-sunk px-3 py-2 text-[12px] text-ink-3">Kopfzeile, Navigation – gehört zu keinem Element</p>
        <div class="relative rounded-[6px] px-4 pt-7 pb-4 outline-2 outline-brand">
          <span :class="chip" class="absolute -top-[10px] left-3 !bg-brand !text-on-brand">data-elysium-element="42"</span>
          <p class="flex items-center gap-2"><span class="text-[17px] font-semibold tracking-[-0.02em]">Schluss mit Maske.</span><span :class="chip">data-elysium-field="headline"</span></p>
          <p class="mt-2.5 h-2 w-[75%] rounded-full bg-sunk" />
          <p class="mt-1.5 h-2 w-[55%] rounded-full bg-sunk" />
        </div>
        <div class="rounded-[6px] border border-dashed border-line-strong px-4 py-3 text-[12px] text-ink-3">nächstes Element <span class="font-mono">…="43"</span></div>
        <p class="rounded-[6px] bg-sunk px-3 py-2 text-[12px] text-ink-3">Fußzeile</p>
      </div>
      <p class="mt-3 w-[470px] text-[12.5px] leading-snug text-ink-3">Die grüne Kante ist der Knoten mit der Markierung: Sie bestimmt Rahmen, Einfüge-Knöpfe und den Ausschnitt der Vorschau.</p>
    </div>

    <!-- Agent → Token → Elysium CMS -->
    <div v-else-if="name === 'mcp'" class="mx-auto w-max">
      <div class="flex items-center gap-3">
        <div :class="box" class="w-[150px] px-4 py-3">
          <p class="text-[14px] font-semibold">KI-Agent</p>
          <p class="mt-0.5 text-[12.5px] leading-snug text-ink-3">Claude, Cursor, eigener Bot</p>
        </div>
        <div class="flex flex-col items-center gap-1"><span :class="chip">Werkzeug + Token</span><PhArrowRight :size="18" class="text-ink-3" /></div>
        <div class="w-[170px] rounded-[10px] border border-brand bg-brand-softer px-4 py-3">
          <p class="text-[14px] font-semibold text-brand">Elysium CMS</p>
          <p class="mt-0.5 text-[12.5px] leading-snug text-ink-2">prüft die Rechte des Kontos hinter dem Token</p>
        </div>
        <PhArrowRight :size="18" class="shrink-0 text-ink-3" />
        <div :class="box" class="w-[130px] px-4 py-3">
          <p class="text-[14px] font-semibold">Arbeitsstand</p>
          <p class="mt-0.5 text-[12.5px] leading-snug text-ink-3">live erst nach Veröffentlichen</p>
        </div>
      </div>
      <p class="mt-4 flex flex-wrap gap-1.5">
        <span v-for="t in ['list_pages', 'get_page', 'add_element', 'update_element', 'publish_page', '…']" :key="t" class="rounded-[5px] bg-surface px-1.5 py-0.5 font-mono text-[11.5px] text-ink-2 ring-1 ring-line">{{ t }}</span>
      </p>
    </div>
  </figure>
</template>
