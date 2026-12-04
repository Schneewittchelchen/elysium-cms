<script setup lang="ts">
import { computed, inject, nextTick, ref } from 'vue';
import { PhCaretDown, PhSparkle } from '@phosphor-icons/vue';
import PopMenu from '../PopMenu.vue';
import Modal from '../Modal.vue';
import FieldWrap from '../FieldWrap.vue';
import { errorMessage, http } from '../../lib/api';
import { EDITOR_RELOAD, editorActionBusy, editorActions, loadPages } from '../../lib/stores';
import { typeIcon } from '../../lib/icons';
import { toast } from '../../lib/ui';
import type { EditorAction } from '../../lib/types';

/**
 * Aktionen, die Extensions im Editor anbieten (z. B. der KI-Assistent: umschreiben, übersetzen). Derselbe Knopf
 * sitzt an der Seite und an jedem Element; gibt es keine Aktionen, ist er nicht da.
 */
const props = defineProps<{
  target: 'page' | 'element';
  pageId: number;
  elementId?: number;
  /** Es gibt ungespeicherte Änderungen */
  unsaved?: boolean;
  /** Am Element: beschriftet und im Stil eines Reiters – steht in der Reiterzeile neben „Inhalt“ und „Einstellungen“ */
  labeled?: boolean;
}>();
const reload = inject<(() => Promise<void> | void) | null>(EDITOR_RELOAD, null);

// Das Übersetzen eines einzelnen Elements gehört in die Übersetzung (dort am Element) – nicht in dieses Menü
const actions = computed(() => editorActions.value.filter((a) => a.target === props.target && !(a.target === 'element' && a.purpose === 'translate')));
/** Steckt hinter dem Knopf (mindestens) eine KI-Funktion? Dann trägt er den KI-Farbverlauf. */
const ai = computed(() => actions.value.some((a) => a.ai));
const single = computed(() => (props.target === 'element' && actions.value.length === 1 ? actions.value[0]! : null));
const idOf = (a: EditorAction) => `${a.extension}/${a.key}`;
/** Läuft gerade eine Aktion genau hier (an dieser Seite bzw. diesem Element)? */
const runningHere = ref(false);

const asking = ref<EditorAction | null>(null);
const input = ref('');
const field = ref<HTMLTextAreaElement | HTMLSelectElement | null>(null);

async function start(action: EditorAction) {
  if (editorActionBusy.value) return;
  if (props.unsaved) return toast.error('Bitte erst speichern – die Aktion arbeitet mit dem gespeicherten Stand.');
  if (!action.input) return run(action, '');
  input.value = action.input.options?.[0]?.value ?? '';
  asking.value = action;
  await nextTick();
  field.value?.focus();
}

async function submit() {
  const action = asking.value;
  if (!action || (action.input?.required && !input.value.trim())) return;
  asking.value = null;
  await run(action, input.value);
}

async function run(action: EditorAction, value: string) {
  editorActionBusy.value = idOf(action);
  runningHere.value = true;
  try {
    const res = await http.post<{ message: string | null }>(`/api/admin/editor-actions/${action.extension}/${action.key}`, {
      pageId: props.pageId,
      elementId: props.elementId ?? null,
      input: value,
    });
    await reload?.();
    void loadPages().catch(() => undefined);
    toast.success(res.message ?? `„${action.label}“ ist fertig`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    editorActionBusy.value = null;
    runningHere.value = false;
  }
}
</script>

<template>
  <template v-if="actions.length">
    <!-- Eine einzige Aktion am Element: ohne Umweg über ein Menü -->
    <button
      v-if="single"
      type="button"
      :class="[labeled ? 'tab h-11 rounded-sm' : 'icon-btn icon-btn-sm', runningHere && ai && 'ai-working']"
      :disabled="!!editorActionBusy"
      :title="labeled ? (single.hint ?? undefined) : single.label"
      @click="start(single)"
    >
      <span v-if="runningHere && !ai" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
      <PhSparkle v-else :size="labeled ? 16 : 15" :weight="ai ? 'fill' : 'regular'" :class="ai && 'ai-icon'" />
      <template v-if="labeled">{{ runningHere ? 'Arbeitet …' : single.label }}</template>
    </button>
    <PopMenu v-else :width="300">
      <template #trigger>
        <button v-if="target === 'page' || labeled" :class="[labeled ? 'tab h-11 rounded-sm' : 'btn btn-ghost btn-sm', runningHere && ai && 'ai-working']" :disabled="!!editorActionBusy">
          <span v-if="runningHere && !ai" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          <PhSparkle v-else :size="15" :weight="ai ? 'fill' : 'regular'" :class="ai && 'ai-icon'" />
          {{ runningHere ? 'Arbeitet …' : 'Assistent' }} <PhCaretDown :size="11" />
        </button>
        <button v-else class="icon-btn icon-btn-sm" :class="runningHere && ai && 'ai-working'" :disabled="!!editorActionBusy" title="Assistent">
          <span v-if="runningHere && !ai" class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
          <PhSparkle v-else :size="15" :weight="ai ? 'fill' : 'regular'" :class="ai && 'ai-icon'" />
        </button>
      </template>
      <button v-for="a in actions" :key="idOf(a)" class="menu-item h-auto py-2" @click="start(a)">
        <component :is="typeIcon(a.icon)" :size="17" :class="a.ai && 'ai-icon'" />
        <span class="min-w-0">
          <span class="block font-medium">{{ a.label }}</span>
          <span v-if="a.hint" class="block text-[12px] leading-snug text-ink-3">{{ a.hint }}</span>
        </span>
      </button>
    </PopMenu>

    <Modal :open="!!asking" :title="asking?.label ?? ''" :subtitle="asking?.hint ?? undefined" :width="480" @close="asking = null">
      <form v-if="asking?.input" id="editor-action-form" @submit.prevent="submit">
        <FieldWrap :label="asking.input.label" :required="asking.input.required" for="editor-action-input">
          <select v-if="asking.input.options" id="editor-action-input" ref="field" v-model="input" class="select">
            <option v-for="o in asking.input.options" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
          <div v-else class="rounded-sm" :class="asking.ai && 'ai-ring'">
            <textarea
              id="editor-action-input"
              ref="field"
              v-model="input"
              class="textarea block min-h-[120px]"
              maxlength="4000"
              :placeholder="asking.input.placeholder ?? ''"
              @keydown.meta.enter.prevent="submit"
              @keydown.ctrl.enter.prevent="submit"
            />
          </div>
        </FieldWrap>
      </form>
      <template #footer>
        <button type="button" class="btn" @click="asking = null">Abbrechen</button>
        <!-- KI-Auslöser sehen überall gleich aus: Funken im Verlauf, 1px-Verlaufsrand, keine gefüllte Fläche -->
        <button type="submit" form="editor-action-form" class="btn" :class="asking?.ai ? 'btn-ai' : 'btn-primary'" :disabled="asking?.input?.required && !input.trim()">
          <PhSparkle v-if="asking?.ai" :size="15" weight="fill" class="ai-icon" /> {{ asking?.ai ? 'Loslegen' : 'Ausführen' }}
        </button>
      </template>
    </Modal>
  </template>
</template>
