<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { PhChatCircle, PhCheck, PhArrowCounterClockwise, PhTrash } from '@phosphor-icons/vue';
import Modal from '../Modal.vue';
import { errorMessage, http } from '../../lib/api';
import { typeByKey } from '../../lib/stores';
import { initials, relativeTime, toast } from '../../lib/ui';
import type { Element } from '../../lib/types';

/**
 * Gemeinsames Arbeiten im Kopf des Editors: wer die Seite gerade auch offen hat, und die Kommentare zur Seite.
 * Ein Lebenszeichen alle paar Sekunden holt beides – ohne dauerhafte Verbindung.
 */
const props = defineProps<{ pageId: number; elements: Element[] }>();
const emit = defineEmits<{ focus: [elementId: number] }>();

interface Comment {
  id: number;
  body: string;
  elementId: number | null;
  author: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  canDelete: boolean;
}

const others = ref<{ id: number; name: string }[]>([]);
const openCount = ref(0);
let timer: ReturnType<typeof setInterval> | undefined;

async function beat(pageId = props.pageId) {
  if (document.hidden) return;
  const res = await http.post<{ others: { id: number; name: string }[]; openComments: number }>(`/api/admin/pages/${pageId}/presence`, {}).catch(() => null);
  if (!res || pageId !== props.pageId) return;
  others.value = res.others;
  openCount.value = res.openComments;
}
const leave = (pageId: number) => void http.post(`/api/admin/pages/${pageId}/presence`, { leave: true }).catch(() => null);
const onVisible = () => void beat();

onMounted(() => {
  void beat();
  timer = setInterval(beat, 10_000);
  document.addEventListener('visibilitychange', onVisible);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  document.removeEventListener('visibilitychange', onVisible);
  leave(props.pageId);
});
watch(
  () => props.pageId,
  (next, prev) => {
    leave(prev);
    others.value = [];
    openCount.value = 0;
    void beat(next);
  },
);

const who = computed(() => {
  const names = others.value.map((o) => o.name);
  return names.length === 1 ? `${names[0]} hat diese Seite gerade auch offen` : `${names.slice(0, -1).join(', ')} und ${names[names.length - 1]} haben diese Seite gerade auch offen`;
});

// ---------------------------------------------------------------- Kommentare
const panel = reactive({ open: false, loading: false, list: [] as Comment[], body: '', elementId: null as number | null, busy: false, showResolved: false });
const input = ref<HTMLTextAreaElement>();

/** Kurzer Name eines Elements: Typ und erster Text */
function labelOf(el: Element) {
  const type = typeByKey(el.type);
  const text = type?.fields.map((f) => (f.type === 'text' ? el.data[f.key] : null)).find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  return text ? `${type?.name ?? el.type} · ${text.trim().slice(0, 40)}` : (type?.name ?? el.type);
}
const elementLabel = (elementId: number) => {
  const el = props.elements.find((e) => e.id === elementId);
  return el ? labelOf(el) : 'Element';
};

function apply(list: Comment[]) {
  panel.list = list;
  openCount.value = list.filter((c) => !c.resolvedAt).length;
}
async function open(elementId: number | null = null) {
  Object.assign(panel, { open: true, loading: true, body: '', elementId });
  try {
    apply(await http.get<Comment[]>(`/api/admin/pages/${props.pageId}/comments`));
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    panel.loading = false;
    nextTick(() => input.value?.focus());
  }
}
defineExpose({ open });

async function send() {
  if (!panel.body.trim() || panel.busy) return;
  panel.busy = true;
  try {
    apply(await http.post<Comment[]>(`/api/admin/pages/${props.pageId}/comments`, { body: panel.body, elementId: panel.elementId }));
    panel.body = '';
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    panel.busy = false;
  }
}
async function resolve(c: Comment, resolved: boolean) {
  try {
    apply(await http.patch<Comment[]>(`/api/admin/comments/${c.id}`, { resolved }));
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
async function remove(c: Comment) {
  try {
    apply(await http.del<Comment[]>(`/api/admin/comments/${c.id}`));
  } catch (err) {
    toast.error(errorMessage(err));
  }
}
function jump(elementId: number) {
  panel.open = false;
  emit('focus', elementId);
}

const openList = computed(() => panel.list.filter((c) => !c.resolvedAt));
const resolvedList = computed(() => panel.list.filter((c) => c.resolvedAt));
</script>

<template>
  <div class="flex items-center gap-2">
    <!-- Wer ist gerade auch hier? -->
    <div v-if="others.length" class="flex items-center" :title="who">
      <span
        v-for="(o, i) in others.slice(0, 3)"
        :key="o.id"
        class="grid size-7 place-items-center rounded-full bg-brand-softer text-[11.5px] font-semibold text-brand ring-2 ring-paper"
        :class="i > 0 && '-ml-1.5'"
      >{{ initials(o.name) }}</span>
      <span v-if="others.length > 3" class="-ml-1.5 grid size-7 place-items-center rounded-full bg-sunk text-[11.5px] font-semibold text-ink-2 ring-2 ring-paper">+{{ others.length - 3 }}</span>
      <span class="sr-only">{{ who }}</span>
    </div>

    <button class="btn @max-2xl:px-3" title="Kommentare zu dieser Seite" @click="open()">
      <PhChatCircle :size="16" /> <span class="@max-2xl:sr-only">Kommentare</span> <span v-if="openCount" class="text-ink-3">{{ openCount }}</span>
    </button>

    <Modal :open="panel.open" title="Kommentare" :width="560" @close="panel.open = false">
      <div class="flex flex-col gap-4">
        <div v-if="panel.loading" class="h-24 animate-pulse rounded-md bg-sunk" />
        <p v-else-if="!panel.list.length" class="text-[14.5px] text-ink-3">Noch keine Kommentare. Schreib dem Team eine Notiz zur Seite oder zu einem einzelnen Element.</p>
        <template v-else>
          <ul v-if="openList.length" class="flex flex-col gap-2">
            <li v-for="c in openList" :key="c.id" class="rounded-md border border-line px-4 py-3">
              <div class="flex items-center gap-2 text-[13px] text-ink-3">
                <span class="font-semibold text-ink-2">{{ c.author ?? 'Gelöschtes Konto' }}</span>
                <span>{{ relativeTime(c.createdAt) }}</span>
                <span class="flex-1" />
                <button class="icon-btn" title="Erledigt" @click="resolve(c, true)"><PhCheck :size="16" /></button>
                <button v-if="c.canDelete" class="icon-btn icon-btn-danger" title="Löschen" @click="remove(c)"><PhTrash :size="16" /></button>
              </div>
              <button v-if="c.elementId" type="button" class="badge mt-1 max-w-full truncate hover:border-line-strong" title="Zum Element springen" @click="jump(c.elementId)">{{ elementLabel(c.elementId) }}</button>
              <p class="mt-1.5 text-[14.5px] break-words whitespace-pre-line">{{ c.body }}</p>
            </li>
          </ul>
          <p v-else class="text-[14.5px] text-ink-3">Alles erledigt.</p>

          <div v-if="resolvedList.length">
            <button type="button" class="text-[13.5px] font-medium text-ink-3 hover:text-ink" @click="panel.showResolved = !panel.showResolved">
              {{ panel.showResolved ? 'Erledigte ausblenden' : `${resolvedList.length} erledigte anzeigen` }}
            </button>
            <ul v-if="panel.showResolved" class="mt-2 flex flex-col gap-2">
              <li v-for="c in resolvedList" :key="c.id" class="rounded-md border border-line bg-sunk/50 px-4 py-3 text-ink-3">
                <div class="flex items-center gap-2 text-[13px]">
                  <span class="font-semibold">{{ c.author ?? 'Gelöschtes Konto' }}</span>
                  <span>erledigt{{ c.resolvedBy ? ` von ${c.resolvedBy}` : '' }} {{ relativeTime(c.resolvedAt) }}</span>
                  <span class="flex-1" />
                  <button class="icon-btn" title="Wieder öffnen" @click="resolve(c, false)"><PhArrowCounterClockwise :size="16" /></button>
                  <button v-if="c.canDelete" class="icon-btn icon-btn-danger" title="Löschen" @click="remove(c)"><PhTrash :size="16" /></button>
                </div>
                <p class="mt-1.5 text-[14.5px] break-words whitespace-pre-line line-through decoration-line-strong">{{ c.body }}</p>
              </li>
            </ul>
          </div>
        </template>

        <form id="comment-form" class="flex flex-col gap-2 border-t border-line pt-4" @submit.prevent="send">
          <textarea ref="input" v-model="panel.body" class="input min-h-[84px] py-2" maxlength="2000" placeholder="Kommentar schreiben …" @keydown.meta.enter.prevent="send" @keydown.ctrl.enter.prevent="send" />
          <select v-if="elements.length" v-model="panel.elementId" class="select max-w-full text-[14px]" aria-label="Worauf bezieht sich der Kommentar?">
            <option :value="null">Zur ganzen Seite</option>
            <option v-for="el in elements" :key="el.id" :value="el.id">Zu: {{ labelOf(el) }}</option>
          </select>
        </form>
      </div>
      <template #footer>
        <button class="btn" @click="panel.open = false">Schließen</button>
        <button class="btn btn-primary" form="comment-form" :disabled="panel.busy || !panel.body.trim()">Kommentieren</button>
      </template>
    </Modal>
  </div>
</template>
