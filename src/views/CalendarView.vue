<script setup>
// Раздел «Календарь»: месяц, неделя, день и список, справа — сегодня.
// События сверяются с Google Calendar на сервере в обе стороны; страница
// раз в минуту перечитывает окно, чтобы правки из Google доезжали сами.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import FullCalendar from "@fullcalendar/vue3";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import ruLocale from "@fullcalendar/core/locales/ru";
import { isMobile } from "@/composables/useIsMobile.js";
import { fetchWorkDay } from "@/components/api.js";
import {
  exchangeGoogleCode,
  fetchCalendarEvents,
  fetchCalendarStatus,
  fetchGoogleAuthUrl,
  setGoogleCalendarId,
  disconnectGoogle,
  syncCalendarNow,
  updateCalendarEvent,
} from "@/components/calendarApi.js";
import CalendarEventModal from "@/components/calendar/CalendarEventModal.vue";
import CalendarTodayPanel from "@/components/calendar/CalendarTodayPanel.vue";
import CalendarRhythmCard from "@/components/calendar/CalendarRhythmCard.vue";
import { RHYTHM, rhythmOf } from "@/components/calendar/monthRhythm.js";
import {
  LAYERS,
  addDays,
  browserZone,
  eventColor,
  layerOf,
  logicalToday,
  ymd,
} from "@/components/calendar/calendarLayers.js";

const route = useRoute();
const router = useRouter();

const fc = ref(null);
const api = () => fc.value?.getApi();

const VIEWS = [
  { key: "dayGridMonth", title: "Месяц" },
  { key: "timeGridWeek", title: "Неделя" },
  { key: "timeGridDay", title: "День" },
  { key: "listMonth", title: "Список" },
];
const VIEW_KEY = "calendar.view";
const HIDDEN_KEY = "calendar.hiddenLayers";

const currentView = ref(
  isMobile.value ? "listMonth" : localStorage.getItem(VIEW_KEY) || "timeGridWeek",
);
const viewTitle = ref("");
const viewMonth = ref(new Date());
const range = ref({ from: "", to: "" });

const rawEvents = ref([]);
const loading = ref(false);
const error = ref("");

const hidden = ref(new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]")));
function toggleLayer(key) {
  const next = new Set(hidden.value);
  next.has(key) ? next.delete(key) : next.add(key);
  hidden.value = next;
  localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
}
const showRhythm = computed(() => !hidden.value.has("rhythm"));
const layerCounts = computed(() => {
  const out = {};
  for (const ev of rawEvents.value) out[ev.category] = (out[ev.category] || 0) + 1;
  return out;
});

// --- Google ---
const status = ref(null);
const syncing = ref(false);
const googleOpen = ref(false);
const calendarIdDraft = ref("");
const googleMessage = ref("");
const redirectUri = `${window.location.origin}/calendar`;

// Время на сетке — в зоне браузера. Не Москва — подписываем, иначе пара в
// 18:30 по Москве, показанная как 16:30, выглядит ошибкой.
const zone = browserZone();
const zoneNote = computed(() => {
  if (zone === "Europe/Moscow") return "";
  const offset = -new Date().getTimezoneOffset() / 60 - 3;
  const sign = offset > 0 ? "+" : "−";
  return offset ? `время ${zone} (МСК${sign}${Math.abs(offset)})` : "";
});

const syncedAgo = computed(() => {
  if (!status.value?.lastSyncAt) return "ещё не сверялось";
  const min = Math.round((Date.now() - new Date(status.value.lastSyncAt).getTime()) / 60000);
  if (min < 1) return "сверено только что";
  if (min < 60) return `сверено ${min} мин назад`;
  return `сверено ${Math.round(min / 60)} ч назад`;
});

async function loadStatus() {
  try {
    status.value = await fetchCalendarStatus();
    calendarIdDraft.value = status.value.calendarId || "primary";
  } catch {
    /* статус — подсказка, без него календарь работает */
  }
}

async function connectGoogle() {
  googleMessage.value = "";
  try {
    const { url } = await fetchGoogleAuthUrl(redirectUri);
    localStorage.setItem("googleRedirectUri", redirectUri);
    window.location.href = url;
  } catch (e) {
    googleMessage.value = e.message;
  }
}

async function syncNow() {
  syncing.value = true;
  googleMessage.value = "";
  try {
    const res = await syncCalendarNow();
    const parts = [];
    if (res.pulled) parts.push(`из Google ${res.pulled}`);
    if (res.pushed) parts.push(`в Google ${res.pushed}`);
    if (res.removed) parts.push(`удалено ${res.removed}`);
    if (res.failed) parts.push(`не ушло ${res.failed}`);
    googleMessage.value = parts.length ? parts.join(", ") : "всё уже совпадает";
    await Promise.all([reload(), loadStatus()]);
  } catch (e) {
    googleMessage.value = e.message;
    await loadStatus();
  } finally {
    syncing.value = false;
  }
}

async function saveCalendarId() {
  try {
    await setGoogleCalendarId(calendarIdDraft.value.trim() || "primary");
    await syncNow();
  } catch (e) {
    googleMessage.value = e.message;
  }
}

async function disconnect() {
  if (!confirm("Отключить Google? События в Google останутся, на сайте — тоже.")) return;
  await disconnectGoogle();
  await loadStatus();
}

// Google вернул сюда с ?code=… — меняем на доступ и сразу сверяем.
async function handleGoogleCallback() {
  const code = route.query.code;
  if (!code) return;
  try {
    await exchangeGoogleCode(code, localStorage.getItem("googleRedirectUri") || redirectUri);
    localStorage.removeItem("googleRedirectUri");
    await router.replace({ path: "/calendar" });
    await loadStatus();
    await syncNow();
  } catch (e) {
    error.value = `Google не подключился: ${e.message}`;
    router.replace({ path: "/calendar" });
  }
}

// --- События ---
async function load(from, to) {
  loading.value = true;
  error.value = "";
  try {
    rawEvents.value = (await fetchCalendarEvents(from, to)) || [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
const reload = () => (range.value.from ? Promise.all([load(range.value.from, range.value.to), loadToday()]) : null);

function toFc(ev) {
  const color = eventColor(ev);
  return {
    id: ev.id,
    title: ev.title,
    start: ev.start,
    end: ev.end,
    allDay: ev.allDay,
    backgroundColor: `color-mix(in srgb, ${color} 22%, #1a1c22)`,
    borderColor: color,
    textColor: `color-mix(in srgb, ${color} 55%, #fff)`,
    classNames: ev.googlePending && status.value?.connected ? ["cal-pending"] : [],
    extendedProps: { raw: ev },
  };
}

// Призрак выделения и перетаскивания — событие без наших данных.
const rawOf = (arg) => arg.event.extendedProps?.raw || {};

// Ритм месяца: в месяце — в клетке дня, в неделе и дне — под заголовком.
function rhythmChips(arg) {
  if (!showRhythm.value || arg.isOther) return [];
  return rhythmOf(arg.date).map((key) => ({ key, ...RHYTHM[key] }));
}

const headTitle = computed(() => {
  if (!currentView.value.endsWith("Month")) return viewTitle.value;
  const month = viewMonth.value.toLocaleDateString("ru-RU", { month: "long" });
  return `${month} ${viewMonth.value.getFullYear()}`;
});

const fcEvents = computed(() =>
  rawEvents.value.filter((ev) => !hidden.value.has(ev.category)).map(toFc),
);

// --- Сегодня ---
const today = ref(logicalToday());
const todayEvents = ref([]);
const todayCards = ref([]);
const todayLoading = ref(false);

async function loadToday() {
  today.value = logicalToday();
  todayLoading.value = true;
  try {
    const [events, day] = await Promise.all([
      fetchCalendarEvents(today.value, addDays(today.value, 2)),
      fetchWorkDay(today.value).catch(() => null),
    ]);
    todayEvents.value = (events || []).filter((ev) => !hidden.value.has(ev.category));
    todayCards.value = day?.items || [];
  } catch {
    /* правая колонка — не повод ломать страницу */
  } finally {
    todayLoading.value = false;
  }
}
watch(hidden, loadToday);

// --- Карточка события ---
const modal = ref(null); // { event } | { draft }

function openEvent(ev) {
  modal.value = { event: ev };
}

function openDraft(draft) {
  modal.value = { draft };
}

function newEvent() {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  openDraft({ start, end: new Date(start.getTime() + 3600 * 1000), allDay: false });
}

function newToday() {
  newEvent();
}

async function onSaved() {
  modal.value = null;
  await reload();
  loadStatus();
}

async function moveEvent(info) {
  const ev = info.event;
  const raw = ev.extendedProps?.raw;
  if (!raw) return info.revert();
  const allDay = ev.allDay;
  const patch = { allDay, timeZone: raw.timeZone || browserZone() };
  if (allDay) {
    patch.start = ymd(ev.start);
    patch.end = ev.end ? ymd(ev.end) : addDays(ymd(ev.start), 1);
  } else {
    patch.start = ev.start.toISOString();
    patch.end = (ev.end || new Date(ev.start.getTime() + 3600 * 1000)).toISOString();
  }
  try {
    await updateCalendarEvent(raw.id, patch, false);
    await reload();
    loadStatus();
  } catch (e) {
    info.revert();
    error.value = e.message;
  }
}

// --- Сетка ---
const height = ref(window.innerHeight - 130);
function onResize() {
  height.value = Math.max(480, window.innerHeight - 130);
}

const options = computed(() => ({
  plugins: [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin],
  locale: ruLocale,
  initialView: currentView.value,
  initialDate: typeof route.query.date === "string" ? route.query.date : undefined,
  headerToolbar: false,
  height: currentView.value === "listMonth" ? "auto" : height.value,
  // Рабочая неделя начинается в воскресенье.
  firstDay: 0,
  nowIndicator: true,
  editable: true,
  selectable: true,
  selectMirror: true,
  dayMaxEvents: true,
  fixedWeekCount: false,
  // В месяце — цветные плашки, а не точки: слой виден с первого взгляда.
  eventDisplay: "block",
  weekNumbers: false,
  slotMinTime: "07:00:00",
  slotMaxTime: "24:00:00",
  scrollTime: "08:00:00",
  slotDuration: "00:30:00",
  allDayText: "весь день",
  noEventsText: "Событий нет",
  eventTimeFormat: { hour: "2-digit", minute: "2-digit", hour12: false },
  slotLabelFormat: { hour: "2-digit", minute: "2-digit", hour12: false },
  events: fcEvents.value,
  datesSet: (info) => {
    viewTitle.value = info.view.title;
    viewMonth.value = info.view.currentStart;
    currentView.value = info.view.type;
    const from = ymd(info.start);
    const to = ymd(info.end);
    if (from !== range.value.from || to !== range.value.to) {
      range.value = { from, to };
      load(from, to);
    }
  },
  select: (info) => {
    openDraft({ start: info.start, end: info.end, allDay: info.allDay });
    api()?.unselect();
  },
  eventClick: (info) => {
    info.jsEvent.preventDefault();
    if (info.event.extendedProps?.raw) openEvent(info.event.extendedProps.raw);
  },
  eventDrop: moveEvent,
  eventResize: moveEvent,
}));

function changeView(key) {
  currentView.value = key;
  if (!isMobile.value) localStorage.setItem(VIEW_KEY, key);
  api()?.changeView(key);
}
const prev = () => api()?.prev();
const next = () => api()?.next();
const goToday = () => api()?.today();

function onKey(e) {
  if (modal.value || googleOpen.value) return;
  const tag = (e.target?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;
  if (e.key === "n" || e.key === "т") newEvent();
  else if (e.key === "t" || e.key === "е") goToday();
  else if (e.key === "ArrowLeft") prev();
  else if (e.key === "ArrowRight") next();
}

let poll = null;
onMounted(async () => {
  window.addEventListener("resize", onResize);
  window.addEventListener("keydown", onKey);
  await handleGoogleCallback();
  loadStatus();
  loadToday();
  // Раз в минуту, и только пока вкладку видно: правки из Google доезжают
  // на сервер поллером, страница их просто перечитывает.
  poll = setInterval(() => {
    if (document.visibilityState === "visible") {
      reload();
      loadStatus();
    }
  }, 60 * 1000);
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", onResize);
  window.removeEventListener("keydown", onKey);
  clearInterval(poll);
});
</script>

<template>
  <div class="cal-page" :class="{ mobile: isMobile }">
    <header class="cal-head">
      <div class="cal-title">
        <p class="cal-kicker">
          <button class="cal-back" title="На главную" @click="router.push('/')">← Главная</button>
          <span>Календарь</span>
          <span v-if="zoneNote" class="cal-zone" title="События показаны в часовой зоне этого устройства">{{ zoneNote }}</span>
        </p>
        <h1>{{ headTitle }}</h1>
      </div>
      <div class="cal-head-right">
        <div class="cal-nav">
          <button class="cal-btn" title="Назад (←)" @click="prev">‹</button>
          <button class="cal-btn" title="Сегодня (T)" @click="goToday">Сегодня</button>
          <button class="cal-btn" title="Вперёд (→)" @click="next">›</button>
        </div>
        <div class="cal-views">
          <button
            v-for="v in VIEWS"
            :key="v.key"
            class="cal-seg"
            :class="{ on: currentView === v.key }"
            @click="changeView(v.key)"
          >
            {{ v.title }}
          </button>
        </div>
        <button class="cal-google" :class="{ ok: status?.connected, bad: status?.lastError }" @click="googleOpen = !googleOpen">
          <span class="cal-g">G</span>
          <template v-if="!status || !status.connected">Подключить Google</template>
          <template v-else>
            <span v-if="syncing">сверяю…</span>
            <span v-else-if="status.lastError">⚠ ошибка сверки</span>
            <span v-else>{{ syncedAgo }}</span>
            <span v-if="status.pending" class="cal-pending-n">⏳ {{ status.pending }}</span>
          </template>
        </button>
        <button class="cal-btn primary" title="Новое событие (N)" @click="newEvent">＋ Событие</button>
      </div>
    </header>

    <div v-if="googleOpen" class="cal-gpanel">
      <template v-if="status && !status.configured">
        <b>Google не настроен на сервере.</b>
        <p>Нужен OAuth-клиент Google: переменные GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET в .env сервера. Пока его нет, календарь работает сам по себе.</p>
      </template>
      <template v-else-if="!status?.connected">
        <b>Связать с Google Calendar</b>
        <p>События отсюда появятся в Google, правки в Google — здесь (раз в пару минут или по кнопке «Сверить»). Удаление тоже ездит в обе стороны.</p>
        <button class="cal-btn primary" @click="connectGoogle">Войти через Google</button>
      </template>
      <template v-else>
        <div class="cal-grow">
          <b>{{ status.email }}</b> · календарь
          <input v-model="calendarIdDraft" class="cal-input" placeholder="primary" />
          <button class="cal-btn" @click="saveCalendarId">Сменить</button>
        </div>
        <div class="cal-muted">
          {{ syncedAgo }}<template v-if="status.pending"> · ждут отправки: {{ status.pending }}</template>
        </div>
        <div v-if="status.lastError" class="cal-err">{{ status.lastError }}</div>
        <div class="cal-row">
          <button class="cal-btn primary" :disabled="syncing" @click="syncNow">{{ syncing ? "Сверяю…" : "⟳ Сверить сейчас" }}</button>
          <button class="cal-btn ghost" @click="disconnect">Отключить</button>
        </div>
      </template>
      <div v-if="googleMessage" class="cal-muted">{{ googleMessage }}</div>
    </div>

    <div v-if="error" class="cal-err cal-err-top">{{ error }} <button class="cal-x" @click="error = ''">✕</button></div>

    <div class="cal-body">
      <aside v-if="!isMobile" class="cal-layers">
        <div class="cal-section">Слои</div>
        <button
          v-for="l in LAYERS"
          :key="l.key"
          class="cal-layer"
          :class="{ off: hidden.has(l.key) }"
          :style="{ '--c': l.color }"
          @click="toggleLayer(l.key)"
        >
          <span class="cal-dot"></span>
          <span class="cal-layer-name">{{ l.emoji }} {{ l.title }}</span>
          <span class="cal-layer-n">{{ layerCounts[l.key] || "" }}</span>
        </button>
        <button
          class="cal-layer"
          :class="{ off: !showRhythm }"
          :style="{ '--c': RHYTHM.goal.color }"
          @click="toggleLayer('rhythm')"
        >
          <span class="cal-dot"></span>
          <span class="cal-layer-name">Ритм месяца</span>
        </button>
        <div class="cal-hint">
          Выдели время на сетке — новое событие. Тащи и растягивай — перенос. Клавиши: N — новое, T — сегодня, ← → — листать.
        </div>
      </aside>

      <main class="cal-main">
        <FullCalendar ref="fc" :options="options">
          <template #dayCellContent="arg">
            <span class="cal-daynum">{{ arg.dayNumberText }}</span>
            <span
              v-for="c in arg.view.type === 'dayGridMonth' ? rhythmChips(arg) : []"
              :key="c.key"
              class="cal-chip"
              :style="{ '--c': c.color }"
            >
              {{ c.title }}
            </span>
          </template>
          <template #dayHeaderContent="arg">
            <span>{{ arg.text }}</span>
            <span
              v-for="c in arg.view.type.startsWith('timeGrid') ? rhythmChips(arg) : []"
              :key="c.key"
              class="cal-chip"
              :style="{ '--c': c.color }"
            >
              {{ c.title }}
            </span>
          </template>
          <template #eventContent="arg">
            <div class="cal-ev" :class="{ list: arg.view.type.startsWith('list') }">
              <span v-if="arg.timeText && !arg.view.type.startsWith('list')" class="cal-ev-time">{{ arg.timeText }}</span>
              <span class="cal-ev-title">
                <template v-if="rawOf(arg).category">{{ layerOf(rawOf(arg).category).emoji }} </template>{{ arg.event.title }}
                <span v-if="rawOf(arg).googleError" title="Google не принял">⚠</span>
              </span>
              <span v-if="rawOf(arg).location && arg.view.type !== 'dayGridMonth'" class="cal-ev-loc">
                {{ rawOf(arg).location }}
              </span>
            </div>
          </template>
        </FullCalendar>
      </main>

      <div class="cal-side">
        <CalendarRhythmCard v-if="showRhythm" :today="today" :month="viewMonth" />
        <CalendarTodayPanel
          class="cal-today"
          :today="today"
          :events="todayEvents"
          :cards="todayCards"
          :loading="todayLoading"
          @open="openEvent"
          @create="newToday"
        />
      </div>
    </div>

    <CalendarEventModal
      v-if="modal"
      :event="modal.event || null"
      :draft="modal.draft || null"
      :google-connected="!!status?.connected"
      @close="modal = null"
      @saved="onSaved"
    />
  </div>
</template>

<style scoped>
.cal-page {
  --bg: #111216;
  --card: #1a1c22;
  --card2: #23262e;
  --line: #2b2e37;
  --ink: #ece9e3;
  --soft: #c4c1bb;
  --mute: #8b8e98;
  width: calc(100% - 48px);
  max-width: 2000px;
  margin: 0 auto;
  padding: 20px 0 24px;
  color: var(--ink);
  font-family: Onest, Inter, system-ui, sans-serif;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 100vh;
  box-sizing: border-box;
}
.cal-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  flex-wrap: wrap;
}
.cal-kicker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin: 0 0 4px;
  color: var(--mute);
  font-size: 14px;
}
.cal-back {
  background: none;
  border: none;
  padding: 0;
  color: var(--mute);
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.cal-back:hover {
  color: var(--ink);
}
.cal-title h1 {
  margin: 0;
  font-size: clamp(30px, 3.4vw, 46px);
  line-height: 1.05;
  font-weight: 700;
}
.cal-title h1::first-letter {
  text-transform: uppercase;
}
.cal-zone {
  font-size: 13px;
}
.cal-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.cal-nav {
  display: flex;
  gap: 6px;
}
.cal-btn {
  border: 1px solid var(--line);
  background: var(--card);
  color: var(--ink);
  border-radius: 10px;
  min-height: 40px;
  padding: 0 14px;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.cal-btn:hover {
  background: var(--card2);
}
.cal-btn.primary {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--bg);
  font-weight: 600;
}
.cal-btn.primary:hover {
  background: #fff;
}
.cal-btn.ghost {
  background: transparent;
}
.cal-btn:focus-visible,
.cal-seg:focus-visible,
.cal-google:focus-visible,
.cal-layer:focus-visible,
.cal-back:focus-visible {
  outline: 2px solid #6fb3ff;
  outline-offset: 2px;
}
.cal-views {
  display: flex;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 3px;
}
.cal-seg {
  border: none;
  background: transparent;
  color: var(--soft);
  min-height: 32px;
  padding: 0 12px;
  border-radius: 7px;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.cal-seg.on {
  background: var(--ink);
  color: var(--bg);
}
.cal-google {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--line);
  background: var(--card);
  color: var(--soft);
  border-radius: 999px;
  min-height: 40px;
  padding: 0 14px 0 8px;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.cal-google.ok {
  border-color: rgba(95, 212, 176, 0.45);
}
.cal-google.bad {
  border-color: rgba(255, 111, 89, 0.55);
}
.cal-g {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: conic-gradient(#ea4335 0 25%, #fbbc05 0 50%, #34a853 0 75%, #4285f4 0);
  color: #fff;
  font-weight: 800;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.cal-pending-n {
  color: #d2b0ff;
}
.cal-gpanel {
  align-self: flex-end;
  width: min(520px, 100%);
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 14px;
}
.cal-gpanel p {
  margin: 0;
  color: var(--soft);
  font-size: 13px;
}
.cal-grow,
.cal-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.cal-input {
  background: var(--bg);
  border: 1px solid var(--line);
  color: var(--ink);
  border-radius: 8px;
  padding: 6px 8px;
  width: 180px;
}
.cal-muted {
  color: var(--mute);
  font-size: 13px;
}
.cal-err {
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.4);
  color: #fca5a5;
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 13px;
}
.cal-err-top {
  display: flex;
  justify-content: space-between;
}
.cal-x {
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
}
.cal-body {
  display: grid;
  grid-template-columns: 190px minmax(0, 1fr) 340px;
  gap: 18px;
  align-items: start;
}
.cal-layers {
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: sticky;
  top: 12px;
}
.cal-section {
  font-size: 14px;
  color: var(--mute);
  margin-bottom: 6px;
}
.cal-layer {
  display: flex;
  align-items: center;
  gap: 10px;
  border: none;
  background: transparent;
  color: var(--ink);
  min-height: 36px;
  padding: 0 8px;
  border-radius: 8px;
  cursor: pointer;
  text-align: left;
  font: inherit;
  font-size: 14px;
}
.cal-layer:hover {
  background: var(--card);
}
.cal-layer.off {
  opacity: 0.4;
}
.cal-layer.off .cal-dot {
  background: transparent;
}
.cal-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--c);
  background: var(--c);
  flex: none;
}
.cal-layer-name {
  flex: 1;
}
.cal-layer-n {
  font-size: 13px;
  color: var(--mute);
}
.cal-hint {
  margin-top: 14px;
  font-size: 13px;
  line-height: 1.45;
  color: var(--mute);
}
.cal-main {
  min-width: 0;
}
.cal-side {
  position: sticky;
  top: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: calc(100vh - 24px);
  overflow-y: auto;
}
.cal-today {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 12px;
}
.cal-daynum {
  min-width: 28px;
  height: 28px;
  margin: -2px 0 0 -4px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  font-size: 15px;
  font-weight: 500;
}
.cal-chip {
  font-size: 12.5px;
  line-height: 1.25;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 6px;
  color: var(--c);
  background: color-mix(in srgb, var(--c) 15%, transparent);
  white-space: normal;
  text-align: left;
  text-transform: none;
}
.cal-ev {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  line-height: 1.25;
  padding: 1px 2px;
  min-width: 0;
}
.cal-ev.list {
  flex-direction: row;
  gap: 10px;
  align-items: baseline;
}
.cal-ev-time {
  font-size: 11px;
  opacity: 0.85;
  font-variant-numeric: tabular-nums;
}
.cal-ev-title {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cal-ev-loc {
  font-size: 11px;
  opacity: 0.8;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 1280px) {
  .cal-body {
    grid-template-columns: minmax(0, 1fr) 320px;
  }
  .cal-layers {
    display: none;
  }
}
.cal-page.mobile {
  width: 100%;
  padding: 10px 8px 90px;
}
.cal-page.mobile .cal-body {
  grid-template-columns: minmax(0, 1fr);
}
.cal-page.mobile .cal-views {
  flex: 1 1 100%;
}
.cal-page.mobile .cal-seg {
  flex: 1;
  padding: 0 6px;
}
.cal-page.mobile .cal-side {
  position: static;
  order: -1;
  max-height: none;
}
.cal-page.mobile .cal-title h1 {
  font-size: 28px;
}
</style>

<style>
/* FullCalendar в тёмной теме сайта: его разметка живёт вне scoped. */
.cal-page .fc {
  --fc-border-color: #2b2e37;
  --fc-page-bg-color: #1a1c22;
  --fc-neutral-bg-color: #1f2128;
  --fc-neutral-text-color: #c4c1bb;
  --fc-list-event-hover-bg-color: #23262e;
  --fc-today-bg-color: rgba(236, 233, 227, 0.04);
  --fc-now-indicator-color: #ff8a5c;
  --fc-highlight-color: rgba(111, 179, 255, 0.18);
  --fc-event-text-color: #ece9e3;
  color: #ece9e3;
  font-size: 13px;
}
.cal-page .fc .fc-col-header-cell-cushion {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 6px 4px 8px;
  color: #8b8e98;
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  text-transform: capitalize;
}
.cal-page .fc .fc-daygrid-day-number {
  color: #ece9e3;
  text-decoration: none;
}
.cal-page .fc .fc-list-day-text,
.cal-page .fc .fc-list-day-side-text {
  color: #ece9e3;
  text-decoration: none;
  text-transform: capitalize;
}
.cal-page .fc .fc-timegrid-slot-label-cushion {
  color: #8b8e98;
  font-variant-numeric: tabular-nums;
}
.cal-page .fc .fc-timegrid-slot-minor {
  border-top-style: dotted;
}
.cal-page .fc .fc-timegrid-col.fc-day-sat {
  background: rgba(0, 0, 0, 0.18);
}
.cal-page .fc-theme-standard .fc-scrollgrid {
  border-radius: 12px;
  overflow: hidden;
}
.cal-page .fc a {
  color: inherit;
}

/* Месяц: каждый день — отдельная карточка, как на бумажном плане. */
.cal-page .fc .fc-dayGridMonth-view {
  --fc-border-color: transparent;
  --fc-page-bg-color: transparent;
  --fc-today-bg-color: transparent;
}
.cal-page .fc-dayGridMonth-view .fc-col-header-cell-cushion {
  align-items: flex-start;
  padding-left: 10px;
}
.cal-page .fc-dayGridMonth-view .fc-daygrid-day-frame {
  margin: 3px;
  background: #1a1c22;
  border: 1px solid #2b2e37;
  border-radius: 10px;
}
.cal-page .fc-dayGridMonth-view .fc-day-sat .fc-daygrid-day-frame {
  background: #16171c;
}
.cal-page .fc-dayGridMonth-view .fc-daygrid-day:hover .fc-daygrid-day-frame {
  background: #23262e;
}
.cal-page .fc-dayGridMonth-view .fc-day-other .fc-daygrid-day-frame {
  opacity: 0.35;
}
.cal-page .fc .fc-daygrid-day-top {
  flex-direction: row;
}
.cal-page .fc-dayGridMonth-view .fc-daygrid-day-number {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  width: 100%;
  padding: 6px 8px 2px;
}
.cal-page .fc .fc-day-today .cal-daynum {
  background: #ece9e3;
  color: #111216;
}

.cal-page .fc .fc-daygrid-block-event .cal-ev {
  flex-direction: row;
  gap: 5px;
  align-items: baseline;
}
.cal-page .fc .fc-event {
  border-radius: 6px;
  box-shadow: none;
}
.cal-page .fc .fc-daygrid-block-event,
.cal-page .fc .fc-timegrid-event {
  border-width: 0 0 0 3px;
}
.cal-page .fc .fc-daygrid-event-dot {
  border-color: inherit;
}
.cal-page .fc .cal-pending {
  background-image: repeating-linear-gradient(45deg, rgba(255, 255, 255, 0.1) 0 6px, transparent 6px 12px);
}
.cal-page .fc .fc-list-event-title,
.cal-page .fc .fc-list-event-time {
  color: #ece9e3;
}
.cal-page .fc .fc-list-day-cushion {
  background: #1f2128;
}
.cal-page .fc .fc-daygrid-more-link {
  color: #6fb3ff;
}
.cal-page .fc .fc-popover {
  background: #1a1c22;
  border-color: #2b2e37;
}
.cal-page .fc .fc-popover-header {
  background: #23262e;
  color: #c4c1bb;
}
</style>
