<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import confetti from "@/composables/useConfetti.js";
import MarkdownView from "./MarkdownView.vue";
import ProjectBand from "./ProjectBand.vue";
import { AUTUMN_COLORS } from "@/composables/useAutumn.js";
import { jiraLinks } from "@/composables/jira.js";
import { fetchBlockers, resolveBlocker, blockerAgeLabel } from "@/components/blockersApi.js";
import {
  checkTask,
  collapseWorkItemTask,
  createWorkItem,
  resetWorkSlots,
  setTaskLogStatus,
  setWorkItemDeadline,
  setWorkSlots,
  setWorkItemCarry,
  setWorkItemStatus,
  setWorkMode,
  updateTaskAPI,
} from "@/components/api.js";
import { projectOfItem, projectOfSub } from "@/composables/dayProjects.js";
import { unshelveSub } from "@/composables/shelved.js";
import { conveyorLocalOn, sendToConveyor } from "@/composables/conveyor.js";
import { siteInstant, siteMinutes, siteTime, siteYmd } from "@/utils/siteTime.js";

// Общий вид дня: все карточки разом. Отсюда день не только читают, но и
// разгребают — карточку можно перетащить в другой статус, закрыть одним
// нажатием и выстроить всё по времени.
const props = defineProps({
  items: { type: Array, default: () => [] },
  note: { type: String, default: "" },
  focus: { type: String, default: "" },
  date: { type: String, default: "" },
  isToday: { type: Boolean, default: false },
  // Подзадачи с главной страницы с дедлайном около этого дня (окно ±сутки).
  mainSubtasks: { type: Array, default: () => [] },
  // Статусы главной страницы с колонкой доски у каждого — по ним переносим.
  taskStatuses: { type: Array, default: () => [] },
  // Незакрытые карточки следующего дня — содержимое колонки «Завтра».
  tomorrow: { type: Array, default: () => [] },
  // Отложенное: { items, subtasks }, одно на все дни.
  shelved: { type: Object, default: () => ({ items: [], subtasks: [] }) },
  // Порядок доски дня: id карточек и подзадач вперемешку.
  boardOrder: { type: Array, default: () => [] },
  // Плашки «до …» колонки «В работе»: { minutes, scope, defined }.
  slots: { type: Object, default: null },
});
const emit = defineEmits([
  "open",
  "open-sub",
  "add",
  "move",
  "reorder",
  "sort",
  "refresh",
  "defer",
  "undefer",
  "open-shelved",
  "unshelve",
]);

const STATUS_META = {
  todo: { label: "План", color: "#5b616e" },
  doing: { label: "В работе", color: "#ffd666" },
  paused: { label: "Пауза", color: "#4aa8ff" },
  done: { label: "Готово", color: "#63c94f" },
  dropped: { label: "Отменено", color: "#e5484d" },
  shelved: { label: "Отложено", color: "#8b7bd8" },
};

// Порядок колонок: сначала то, чем занят, потом план, в конце закрытое.
// Подсказка в пустой колонке: у крайних она объясняет, что сюда таскают.
const EMPTY_HINT = {
  done: "сюда — закрытое",
  dropped: "сюда — отменённое",
};

const GROUPS = [
  { key: "doing", title: "В работе" },
  { key: "todo", title: "План" },
  { key: "paused", title: "Пауза" },
  { key: "done", title: "Сделано" },
  { key: "dropped", title: "Отменено" },
];

// Колонки статусов держим на месте, даже когда пустые, и «Отменено» тоже:
// стоило показывать её только на время перетаскивания — колонок становилось
// пять вместо четырёх, и вся доска меняла ширину прямо под рукой.
// Колонка — один список: подзадачи с главной и карточки дня вперемешку, в
// том порядке, в каком их выстроили руками. Кого в сохранённом порядке ещё
// нет, стоит там же, где стоял раньше: новая подзадача — вверху колонки,
// новая карточка — внизу.
const boardRank = computed(() => new Map(props.boardOrder.map((id, i) => [id, i])));

function rankOf(id, fallback) {
  const rank = boardRank.value.get(id);
  return rank === undefined ? fallback : rank;
}

const columns = computed(() =>
  GROUPS.map((g) => {
    const items = props.items.filter((i) => i.status === g.key);
    const subs = subsByColumn.value[g.key] || [];
    const cards = [
      ...subs.map((sub) => ({ id: sub.id, sub, rank: rankOf(sub.id, -1) })),
      ...items.map((item) => ({ id: item.id, item, rank: rankOf(item.id, Infinity) })),
    ].sort((a, b) => a.rank - b.rank); // sort стабилен: равные остаются как были
    return { ...g, items, subs, cards };
  }),
);

// --- Проекты ---

const projectOf = (card) => (card.sub ? projectOfSub(card.sub) : projectOfItem(card.item));
const NO_PROJECT = "";
const titleOf = (card) => projectOf(card)?.title ?? NO_PROJECT;

// Проекты дня с числом незакрытых дел. Одна и та же задача на главной бывает
// заведена на каждый месяц заново, поэтому сводим по названию.
const projects = computed(() => {
  const byTitle = new Map();
  for (const g of columns.value) {
    for (const card of g.cards) {
      const project = projectOf(card) || { title: NO_PROJECT, color: "#5b616e", sticker: "" };
      const known = byTitle.get(project.title) || { ...project, open: 0 };
      if (g.key !== "done" && g.key !== "dropped") known.open++;
      byTitle.set(project.title, known);
    }
  }
  return [...byTitle.values()].sort(
    (a, b) =>
      Number(a.title === NO_PROJECT) - Number(b.title === NO_PROJECT) ||
      b.open - a.open ||
      a.title.localeCompare(b.title),
  );
});

// Выбор переживает перезагрузку дня: доска пересобирается после каждой отметки.
const savedProject = sessionStorage.getItem("wsProject");
const pickedProject = ref(savedProject === null ? null : savedProject);
watch(pickedProject, (title) => {
  if (title === null) sessionStorage.removeItem("wsProject");
  else sessionStorage.setItem("wsProject", title);
});
const activeProject = computed(() =>
  projects.value.some((p) => p.title === pickedProject.value) ? pickedProject.value : null,
);

const groups = computed(() =>
  activeProject.value === null
    ? columns.value
    : columns.value.map((g) => ({
        ...g,
        cards: g.cards.filter((card) => titleOf(card) === activeProject.value),
      })),
);

// Новый порядок всей доски после того, как карточку бросили в колонку column
// перед beforeId (null — в конец колонки). Отдаём порядок целиком, по всем
// колонкам: сервер хранит его одной строкой на день.
function orderAfterDrop(id, column, beforeId) {
  const byColumn = {};
  for (const g of columns.value) {
    byColumn[g.key] = g.cards.map((c) => c.id).filter((cardId) => cardId !== id);
  }
  const target = byColumn[column];
  if (target) {
    const at = beforeId ? target.indexOf(beforeId) : -1;
    if (at < 0) target.push(id);
    else target.splice(at, 0, id);
  }
  return GROUPS.flatMap((g) => byColumn[g.key]);
}

// --- Подзадачи с главной страницы ---

// Сервер отдаёт окно в сутки по краям: календарный день у дедлайна свой в
// каждой таймзоне, и решает его тот, кто этот день видит, — браузер.
function localDay(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return siteYmd(d);
}

// Дедлайн подзадачи — это «сделать до», поэтому в дне стоят не только
// сегодняшние сроки: то, что надо успеть до завтра или до послезавтра, уже
// сегодня на виду. На неделю вперёд — дальше доска превращается в список всего
// на свете. Просрочка в день не поднимается: на главной её сотни, и день
// становился свалкой — для неё есть «Обновить даты» в задаче.
const SUB_HORIZON_DAYS = 7;

// Смещение срока от этого дня в целых сутках: 0 — сегодня, 1 — завтра.
// Считаем по календарным дням, а не по часам: иначе переход на зимнее время
// сдвигал бы всё на день.
function subOffset(sub) {
  const day = localDay(sub.deadline);
  if (!day || !props.date) return null;
  const diff = new Date(`${day}T00:00:00`) - new Date(`${props.date}T00:00:00`);
  if (Number.isNaN(diff)) return null;
  return Math.round(diff / 86400000);
}

// Плашка срока: у сегодняшних — время или обратный отсчёт последнего часа,
// у остальных — на сколько дней дело отстоит от этого дня.
function computeSubDue(sub) {
  const offset = subOffset(sub);
  if (offset === null) return { offset: null, tone: "", label: "" };
  if (offset === 0) {
    const urgency = urgencyOf(sub.deadline, sub.done);
    return {
      offset,
      tone: urgency?.tone === "over" ? "bad" : urgency?.tone === "soon" ? "soon" : "",
      label: urgency?.label || subTime(sub),
    };
  }
  if (offset === 1) return { offset, tone: "later", label: `завтра, ${subTime(sub)}` };
  if (offset === 2) return { offset, tone: "later", label: `послезавтра, ${subTime(sub)}` };
  return { offset, tone: "later", label: `через ${offset} ${dayWord(offset)}` };
}

const subDueMap = computed(() => {
  const map = new Map();
  for (const sub of props.mainSubtasks) map.set(sub.id, computeSubDue(sub));
  return map;
});
const subDue = (sub) => subDueMap.value.get(sub.id) || { offset: null, tone: "", label: "" };

// Сервер отдаёт окно с запасом по краям, окончательный отбор — здесь: где
// проходит граница суток, знает только браузер со своей таймзоной.
const visibleSubs = computed(() =>
  props.mainSubtasks
    .filter((sub) => {
      const offset = subDue(sub).offset;
      return offset !== null && offset >= 0 && offset <= SUB_HORIZON_DAYS;
    })
    .sort((a, b) => subDue(a).offset - subDue(b).offset),
);

const subsByColumn = computed(() => {
  const byColumn = {};
  for (const sub of visibleSubs.value) {
    const key = sub.column || "todo";
    (byColumn[key] = byColumn[key] || []).push(sub);
  }
  return byColumn;
});

function subTime(sub) {
  return siteTime(sub.deadline);
}

const subBusy = ref(new Set());
const subError = ref("");

// Галочку ставим сразу, ответ сервера её только подтверждает: ждать перезагрузку
// дня ради одного клика — ровно то, из-за чего задачи не закрывают.
async function toggleSub(sub, event) {
  event.stopPropagation();
  if (subBusy.value.has(sub.id)) return;
  const next = !sub.done;
  sub.done = next;
  if (next) {
    sub.column = "done";
    celebrate(sub.id, event.currentTarget.closest(".ovw-sub"));
  }
  subBusy.value = new Set(subBusy.value).add(sub.id);
  subError.value = "";
  try {
    await checkTask(sub.id, next);
    emit("refresh");
  } catch (e) {
    sub.done = !next;
    subError.value = e.message || "не удалось отметить подзадачу";
  } finally {
    const rest = new Set(subBusy.value);
    rest.delete(sub.id);
    subBusy.value = rest;
  }
}

// Перенос подзадачи между колонками — это смена её статуса на главной. Какой
// именно статус подставить, знает сервер: он же и разложил статусы по
// колонкам, а называться «В работе» у пользователя может что угодно.
function statusForColumn(column) {
  return props.taskStatuses.find((st) => st.column === column) || null;
}

// Название статуса пишем, только когда колонка сама его не говорит: в «В работе»
// лежит и «На проверке», а «Бэклог» в «Плане» — повтор на каждой карточке.
function ownStatus(sub) {
  return !!sub.statusName && !sub.done && statusForColumn(sub.column)?.id !== sub.statusId;
}

async function moveSub(sub, column, card) {
  if (column === "dropped") {
    subError.value = "подзадачу с главной нельзя отменить — только закрыть или вернуть в план";
    return;
  }
  const status = statusForColumn(column);
  if (!status) {
    subError.value = `на главной нет статуса для колонки «${STATUS_META[column].label}»`;
    return;
  }

  const wasDone = sub.done;
  const nowDone = column === "done";
  sub.column = column;
  sub.done = nowDone;
  sub.statusId = status.id;
  sub.statusName = status.name;
  sub.statusColor = status.color;
  if (nowDone && !wasDone) celebrate(sub.id, card);

  subError.value = "";
  try {
    // Галочка и статус — разные вещи: в «Сделано» подзадача должна и закрыться.
    if (nowDone !== wasDone) await checkTask(sub.id, nowDone);
    await setTaskLogStatus({ taskId: sub.id, statusId: status.id, entryDate: props.date });
    emit("refresh");
  } catch (e) {
    subError.value = e.message || "не удалось сменить статус подзадачи";
    emit("refresh");
  }
}

// Подзадача — не карточка дня, но одним нажатием ею становится: так у неё
// появляются время, полотно и всё остальное хозяйство ежедневника.
// Карточка из подзадачи — это та же подзадача, а не вторая такая же, поэтому
// сразу схлопываем: иначе в колонке оставались две строки об одном деле.
async function subToDay(sub, event) {
  event.stopPropagation();
  subError.value = "";
  try {
    const created = await createWorkItem({
      date: props.date,
      title: sub.title,
      color: sub.color || sub.parentColor || "",
      workMode: sub.workMode || "",
      taskIds: [sub.id],
    });
    if (created?.id) await collapseWorkItemTask(created.id, sub.id, true);
    emit("refresh");
  } catch (e) {
    subError.value = e.message || "не удалось перенести в день";
  }
}

// Схлопнуть подзадачу с уже существующей карточкой дня, которая к ней привязана:
// карточку заводили руками, а подзадача приехала сюда своим дедлайном — дело
// одно, строк две.
async function collapseSub(sub, event) {
  event.stopPropagation();
  if (!sub.linkedItemId || subBusy.value.has(sub.id)) return;
  subBusy.value = new Set(subBusy.value).add(sub.id);
  subError.value = "";
  try {
    await collapseWorkItemTask(sub.linkedItemId, sub.id, true);
    emit("refresh");
  } catch (e) {
    subError.value = e.message || "не удалось схлопнуть";
  } finally {
    const rest = new Set(subBusy.value);
    rest.delete(sub.id);
    subBusy.value = rest;
  }
}

// Схлопнутые привязки карточки: по ним рисуем плашку и разворачиваем обратно.
function collapsedTasks(item) {
  return (item.tasks || []).filter((t) => t.collapsed);
}

async function expandTask(item, task, event) {
  event.stopPropagation();
  try {
    await collapseWorkItemTask(item.id, task.id, false);
    emit("refresh");
  } catch (e) {
    subError.value = e.message || "не удалось развернуть";
  }
}

// --- Колонка «Завтра» ---

// Шестая колонка доски — не статус, а следующий день. Всё, что сегодня не
// успевается, уезжает туда одним движением: раньше для этого нужно было
// открыть карточку, найти перенос и выбрать дату.
const NEXT = "__next";

const nextDate = computed(() => {
  const d = new Date(props.date + "T12:00:00");
  d.setDate(d.getDate() + 1);
  return localDay(d);
});

const nextTitle = computed(() =>
  props.isToday
    ? "Завтра"
    : new Date(nextDate.value + "T12:00:00").toLocaleDateString("ru-RU", {
        day: "numeric",
        month: "long",
      }),
);

// Дедлайн едет вместе с карточкой — иначе перенесённая задача с утра уже
// просрочена. Выключатель рядом с заголовком колонки, состояние помнится.
const shiftDue = ref(localStorage.getItem("deferShiftDeadline") !== "0");
watch(shiftDue, (v) => localStorage.setItem("deferShiftDeadline", v ? "1" : "0"));

function deferItem(id) {
  emit("defer", { id, shiftDeadline: shiftDue.value });
}

// Тот же сдвиг на целые сутки, что и на сервере: время суток у срока обязано
// остаться прежним, иначе «к 11 утра» превращается в «к 03:00».
function nextDayDeadline(value) {
  const at = new Date(value);
  const days = Math.round((Date.parse(nextDate.value) - Date.parse(siteYmd(at))) / 86400000);
  return new Date(at.getTime() + days * 86400000);
}

// Подзадача с главной живёт в дне не размещением, а дедлайном: перенести её
// на завтра — значит подвинуть срок. Флажок «дедлайны» тут не спрашиваем,
// двигать нечего больше.
async function deferSub(sub) {
  if (!sub.deadline) {
    subError.value = "у подзадачи нет срока — переносить нечего";
    return;
  }
  subError.value = "";
  try {
    await updateTaskAPI(sub.id, {
      title: sub.title,
      start: sub.start || null,
      end: nextDayDeadline(sub.deadline).toISOString(),
      color: sub.color || "",
    });
    emit("refresh");
  } catch (e) {
    subError.value = e.message || "не удалось перенести подзадачу";
  }
}

// --- Отложенное ---

// Отложенное не привязано ко дню: лежит под «Завтра» на любой дате, пока его
// не вернут.
const shelvedCount = computed(() => props.shelved.items.length + props.shelved.subtasks.length);
const shelfOpen = ref(localStorage.getItem("wsShelfOpen") !== "0");
watch(shelfOpen, (v) => localStorage.setItem("wsShelfOpen", v ? "1" : "0"));

async function returnSub(sub) {
  subError.value = "";
  try {
    await unshelveSub(sub, props.date, props.taskStatuses);
  } catch (e) {
    subError.value = e.message || "не удалось вернуть подзадачу";
  }
  emit("refresh");
}

// --- Плашки «до …» в колонке «В работе» ---

// Плашка — это срок: карточка в «до 14» сдаётся сегодня к 14:00. Поэтому
// своей связи «карточка — плашка» нет, карточка стоит в той плашке, куда
// упирается её дедлайн. Перетащил в другую — сменился срок. Время плашки
// прошло — плашка сгорает, и всё незакрытое из неё уезжает в ближайшую живую.
const SLOT_NONE = "none";
const slotMinutes = computed(() => props.slots?.minutes || []);

// Минуты срока от начала этого дня; срок не на этот день — null.
// «До 24:00» — это полночь следующих суток.
function minutesOnDay(deadline) {
  if (!deadline) return null;
  const d = new Date(deadline);
  if (Number.isNaN(d.getTime())) return null;
  const day = localDay(d);
  const min = siteMinutes(d);
  if (day === props.date) return min;
  if (day === nextDate.value && min === 0) return 24 * 60;
  return null;
}

// Первая плашка, до которой срок успевает; срок позже последней — в последней.
function slotOfMinutes(min) {
  const list = slotMinutes.value;
  if (min === null || !list.length) return SLOT_NONE;
  return list.find((m) => m >= min) ?? list[list.length - 1];
}

function cardSlot(card) {
  if (card.sub) return slotOfMinutes(minutesOnDay(card.sub.deadline));
  if (!card.item.deadlineHasTime) return SLOT_NONE;
  return slotOfMinutes(minutesOnDay(card.item.deadline));
}

function slotDeadline(slot) {
  if (slot === SLOT_NONE) return null;
  return siteInstant(props.date, slot).toISOString(); // 1440 минут — полночь следующих суток
}

function slotTitle(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `до ${h}:${String(m).padStart(2, "0")}` : `до ${h}`;
}

// Состояние плашки видно только сегодня: сгорела, идёт сейчас или впереди.
function slotState(min) {
  if (!props.isToday) return { state: "", label: "" };
  const now = nowMin.value;
  if (min <= now) return { state: "burnt", label: "сгорела" };
  const current = slotMinutes.value.find((m) => m > now);
  if (min === current) return { state: "current", label: `осталось ${humanMinutes(min - now)}` };
  return { state: "", label: "" };
}

const doingSections = computed(() => {
  const doing = groups.value.find((g) => g.key === "doing");
  const sections = [
    { key: SLOT_NONE, title: "Без срока", state: "", label: "", cards: [] },
    ...slotMinutes.value.map((m) => ({ key: m, title: slotTitle(m), ...slotState(m), cards: [] })),
  ];
  const byKey = new Map(sections.map((s) => [s.key, s]));
  for (const card of doing?.cards || []) byKey.get(cardSlot(card)).cards.push(card);
  return sections;
});

// Колонка без плашек — одна секция без заголовка.
function sectionsOf(g) {
  if (g.key === "doing" && slotMinutes.value.length) return doingSections.value;
  return [{ key: null, title: "", state: "", label: "", cards: g.cards }];
}

// Подзадача с главной живёт в дне своим сроком: в плашку её кладут, двигая
// дедлайн на главной. Снять срок нельзя — она тогда исчезнет из дня.
async function setSubSlot(sub, slot) {
  if (slot === SLOT_NONE) {
    subError.value = "у подзадачи с главной срок обязателен — положите её в плашку";
    return false;
  }
  const end = slotDeadline(slot);
  sub.deadline = end;
  try {
    await updateTaskAPI(sub.id, {
      title: sub.title,
      start: sub.start || null,
      end,
      color: sub.color || "",
    });
    return true;
  } catch (e) {
    subError.value = e.message || "не удалось сменить срок подзадачи";
    return false;
  }
}

// Сгорание: время плашки прошло — всё незакрытое из неё и из прошлых плашек
// едет в ближайшую живую. Если сгорели все, переносить некуда: дальше это
// дело колонки «Завтра». Неудачный перенос второй раз не пробуем, иначе
// каждый тик часов долбил бы сервер той же ошибкой.
const burning = new Set();
const burnFailed = new Set();

async function burnSlots() {
  if (!props.isToday || !slotMinutes.value.length) return;
  const now = nowMin.value;
  const target = slotMinutes.value.find((m) => m > now);
  if (target === undefined) return;

  const doing = columns.value.find((g) => g.key === "doing");
  const due = (doing?.cards || []).filter((card) => {
    const slot = cardSlot(card);
    if (slot === SLOT_NONE || slot > now) return false;
    if (card.sub?.done) return false;
    return !burning.has(card.id) && !burnFailed.has(card.id);
  });
  if (!due.length) return;

  const end = slotDeadline(target);
  await Promise.all(
    due.map(async (card) => {
      burning.add(card.id);
      try {
        if (card.sub) {
          if (!(await setSubSlot(card.sub, target))) burnFailed.add(card.id);
        } else {
          await setWorkItemDeadline(card.item.id, end);
          card.item.deadline = end;
          card.item.deadlineHasTime = true;
        }
      } catch (e) {
        burnFailed.add(card.id);
        subError.value = e.message || "плашка сгорела, но перенести задачу не удалось";
      } finally {
        burning.delete(card.id);
      }
    }),
  );
  emit("refresh");
}

// --- Настройка плашек ---

const WEEKDAY_EVERY = [
  "",
  "каждый понедельник",
  "каждый вторник",
  "каждую среду",
  "каждый четверг",
  "каждую пятницу",
  "каждую субботу",
  "каждое воскресенье",
];
const DEFAULT_SLOTS = [600, 840, 1080, 1380];

const slotScopes = computed(() => {
  const wd = new Date(props.date + "T12:00:00").getDay() || 7;
  return [
    { key: "day", label: `только ${dateWords(props.date)}` },
    { key: "week", label: "каждый день этой недели" },
    { key: "weekday", label: WEEKDAY_EVERY[wd] },
    { key: "always", label: "всегда — до победного" },
  ];
});

const SCOPE_SOURCE = {
  day: "на этот день",
  week: "на эту неделю",
  weekday: "по этому дню недели",
  always: "общий набор",
  default: "стандартный набор",
};

const slotEditor = ref(null);

function openSlotEditor() {
  const scope = props.slots?.scope;
  slotEditor.value = {
    minutes: [...slotMinutes.value],
    scope: !scope || scope === "default" ? "always" : scope,
    time: "",
    busy: false,
    error: "",
  };
}

function addSlotTime() {
  const ed = slotEditor.value;
  const match = /^(\d{1,2}):(\d{2})$/.exec(ed.time || "");
  if (!match) return;
  const min = Number(match[1]) * 60 + Number(match[2]);
  if (min < 1) {
    ed.error = "плашка «до 00:00» ничего не значит";
    return;
  }
  ed.error = "";
  ed.minutes = [...new Set([...ed.minutes, min])].sort((a, b) => a - b);
  ed.time = "";
}

function removeSlotTime(min) {
  slotEditor.value.minutes = slotEditor.value.minutes.filter((m) => m !== min);
}

async function saveSlots() {
  const ed = slotEditor.value;
  ed.busy = true;
  ed.error = "";
  try {
    await setWorkSlots({ date: props.date, scope: ed.scope, minutes: ed.minutes });
    slotEditor.value = null;
    emit("refresh");
  } catch (e) {
    ed.error = e.message;
    ed.busy = false;
  }
}

async function resetSlotScope(scope) {
  const ed = slotEditor.value;
  ed.busy = true;
  ed.error = "";
  try {
    await resetWorkSlots(props.date, scope);
    slotEditor.value = null;
    emit("refresh");
  } catch (e) {
    ed.error = e.message;
    ed.busy = false;
  }
}

const dayItems = computed(() => props.items.filter((i) => i.status !== "shelved"));
const done = computed(() => dayItems.value.filter((i) => i.status === "done").length);
const total = computed(() => dayItems.value.filter((i) => i.status !== "dropped").length);
const percent = computed(() => (total.value ? Math.round((done.value / total.value) * 100) : 0));
const left = computed(() => Math.max(0, total.value - done.value));

// --- Время ---

// Часы тикают сами: «через 20 минут» на карточке, которая не обновляется,
// врёт уже через минуту после открытия страницы.
const nowMin = ref(minutesNow());
const nowTs = ref(Date.now());
let clock = null;

function minutesNow() {
  return siteMinutes();
}

const DAY_FROM = 6 * 60; // шкалу начинаем с шести утра: ночь на ней — пустое место
const DAY_TO = 24 * 60;

function fmt(min) {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

function humanMinutes(minutes) {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h && m) return `${h} ч ${m} м`;
  if (h) return `${h} ч`;
  return `${m} м`;
}

function trackPos(min) {
  return Math.max(0, Math.min(100, ((min - DAY_FROM) / (DAY_TO - DAY_FROM)) * 100));
}

function computeTime(item) {
  const start = item.plannedStartMin;
  if (start == null || start < 0) return null;
  const end = item.plannedEndMin > start ? item.plannedEndMin : null;
  const closed = item.status === "done" || item.status === "dropped";
  const till = end ?? start;

  let tone = "";
  let rel = "";
  if (props.isToday && !closed) {
    const now = nowMin.value;
    if (now >= start && now <= till) {
      tone = "live";
      rel = "идёт сейчас";
    } else if (now < start) {
      const diff = start - now;
      if (diff <= 60) tone = "soon";
      rel =
        diff < 60
          ? `через ${diff} мин`
          : `через ${humanMinutes(Math.round(diff / 5) * 5)}`;
    } else {
      tone = "late";
      const diff = now - till;
      rel = diff < 60 ? `${diff} мин назад` : `${Math.floor(diff / 60)} ч назад`;
    }
  }

  return {
    start: fmt(start),
    end: end ? fmt(end) : "",
    dur: end ? humanMinutes(end - start) : "",
    rel,
    tone,
    left: trackPos(start),
    width: Math.max(1.5, trackPos(end ?? start + 15) - trackPos(start)),
  };
}

const timeMap = computed(() => new Map(props.items.map((i) => [i.id, computeTime(i)])));
const timeOf = (item) => timeMap.value.get(item.id);
const nowPos = computed(() => trackPos(nowMin.value));

function deadlineLabel(item) {
  if (!item.deadline) return "";
  if (!item.deadlineHasTime) return "до конца дня";
  return siteTime(item.deadline);
}

function isOverdue(item) {
  if (!item.deadline || item.status === "done" || item.status === "dropped") return false;
  return new Date(item.deadline) < new Date();
}

// Последний час до срока карточка показывает собой, а не строкой мелким
// шрифтом: рамка греется, счётчик идёт в минутах и тикает вместе с часами.
function urgencyOf(deadline, closed) {
  if (!deadline || closed) return null;
  const left = Math.round((new Date(deadline).getTime() - nowTs.value) / 60000);
  if (left < 0) return { tone: "over", label: `просрочено на ${humanMinutes(-left) || "минуту"}` };
  if (left <= 60) return { tone: "soon", label: left < 1 ? "меньше минуты" : `осталось ${left} мин` };
  return null;
}

const itemUrgency = (item) =>
  urgencyOf(item.deadline, item.status === "done" || item.status === "dropped");


// --- Карточка ---

function checkProgress(item) {
  const total = item.checks?.length || 0;
  if (!total) return null;
  const doneCount = item.checks.filter((c) => c.done).length;
  return { total, done: doneCount, percent: Math.round((doneCount / total) * 100) };
}

// Короткая выжимка полотна — без markdown-разметки, только суть.
function excerpt(item) {
  const text = (item.body || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~\-]/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 160 ? text.slice(0, 160) + "…" : text;
}

// Блокеры бывают двух родов: свои у карточки дня и унаследованные от
// привязанных задач с главной. В счётчик дня идут и те, и те.
const blockersTotal = computed(() =>
  dayItems.value.reduce(
    (sum, i) =>
      sum +
      (i.openBlockers || 0) +
      (i.tasks || []).reduce((s, t) => s + (t.openBlockers || 0), 0),
    visibleSubs.value.reduce((s, sub) => s + (sub.openBlockers || 0), 0),
  ),
);

// Сами блокеры дня — по нажатию на счётчик. Сервер отдаёт все открытые, здесь
// оставляем те, что висят на карточках и подзадачах этой доски, и каждому
// находим, что открыть: подзадачу — в её ящике, задачу с главной — в карточке.
const blockersOpen = ref(false);
const allBlockers = ref([]);
const blockersError = ref("");
const resolvingBlocker = ref("");

const dayBlockers = computed(() => {
  const items = new Map(dayItems.value.map((i) => [i.id, i]));
  const subs = new Map(visibleSubs.value.map((s) => [s.id, s]));
  const linked = new Map();
  for (const item of dayItems.value) {
    for (const task of item.tasks || []) linked.set(task.id, { item, task });
  }

  const out = [];
  for (const b of allBlockers.value) {
    const sub = subs.get(b.taskId);
    const item = items.get(b.itemId);
    const link = linked.get(b.taskId);
    if (sub) out.push({ ...b, place: sub.title, open: () => emit("open-sub", sub.id) });
    else if (item) out.push({ ...b, place: item.title, open: () => emit("open", item.id) });
    else if (link) {
      out.push({
        ...b,
        place: `${link.item.title} → ${link.task.title}`,
        open: () => emit("open", link.item.id),
      });
    }
  }
  return out;
});

async function loadBlockers() {
  blockersError.value = "";
  try {
    allBlockers.value = (await fetchBlockers()) || [];
  } catch (e) {
    blockersError.value = e.message || "не удалось загрузить блокеры";
  }
}

function toggleBlockers() {
  blockersOpen.value = !blockersOpen.value;
  if (blockersOpen.value) loadBlockers();
}

async function dropBlocker(b) {
  resolvingBlocker.value = b.id;
  try {
    await resolveBlocker(b.source, b.id);
    allBlockers.value = allBlockers.value.filter((x) => x.id !== b.id);
    forgetBlocker(b);
  } catch (e) {
    blockersError.value = e.message || "не удалось снять блокер";
  } finally {
    resolvingBlocker.value = "";
  }
}

// Счётчики правим на месте, а не перезагрузкой дня: она пересобирает доску, и
// раскрытый список схлопывался бы после каждого снятого блокера.
function forgetBlocker(b) {
  for (const item of props.items) {
    if (item.id === b.itemId) item.openBlockers--;
    for (const task of item.tasks || []) {
      if (task.id === b.taskId) task.openBlockers--;
    }
  }
  for (const sub of props.mainSubtasks) {
    if (sub.id === b.taskId) sub.openBlockers--;
  }
}

// Блокер поставили или сняли в карточке — раскрытый список не должен врать.
watch(blockersTotal, () => {
  if (blockersOpen.value) loadBlockers();
});

// Отметить карточку «переносить, пока не закрою» одним нажатием: выбирать
// такие задачи приходится пачкой, лезть в редактор ради галочки — долго.
const carryBusy = ref(new Set());

async function toggleCarry(item, event) {
  event.stopPropagation();
  if (carryBusy.value.has(item.id)) return;
  carryBusy.value = new Set(carryBusy.value).add(item.id);
  const next = !item.autoCarry;
  item.autoCarry = next; // отзывчиво: сервер подтвердит на перезагрузке дня
  try {
    await setWorkItemCarry(item.id, next);
    emit("refresh");
  } catch (e) {
    item.autoCarry = !next;
    subError.value = e.message || "не удалось переключить перенос";
  } finally {
    const busy = new Set(carryBusy.value);
    busy.delete(item.id);
    carryBusy.value = busy;
  }
}

// «Делаю с ИИ / руками» прямо на доске — у карточки дня и у подзадачи с
// главной. Нажатие на уже выбранное снимает пометку.
const modeBusy = ref(new Set());

async function pickMode(kind, target, mode, event) {
  event.stopPropagation();
  if (modeBusy.value.has(target.id)) return;
  modeBusy.value = new Set(modeBusy.value).add(target.id);
  const prev = target.workMode || "";
  const next = prev === mode ? "" : mode;
  target.workMode = next; // отзывчиво, без перезагрузки дня
  try {
    await setWorkMode(kind, target.id, next);
  } catch (e) {
    target.workMode = prev;
    subError.value = e.message || "не удалось сохранить пометку";
    return;
  } finally {
    const busy = new Set(modeBusy.value);
    busy.delete(target.id);
    modeBusy.value = busy;
  }
  if (next === "ai" && conveyorLocalOn()) await sendPickToConveyor(kind, target);
}

// Режим А конвейера задач: дело с 🤖 сразу уходит конвейеру на этом
// компьютере. Забранная карточка встаёт «в работе» — как при режиме Б, когда
// её забирает сам конвейер.
async function sendPickToConveyor(kind, target) {
  const isCard = kind === "items";
  try {
    const result = await sendToConveyor({
      ref: (isCard ? "card:" : "task:") + target.id,
      title: target.title,
      parent: target.parentTitle || null,
    });
    if (!result.taken) {
      subError.value = "конвейер не взял: " + result.reason;
      return;
    }
    if (isCard) {
      await setWorkItemStatus(target.id, { status: "doing", date: props.date });
      emit("refresh");
    }
  } catch (e) {
    subError.value = e.message;
  }
}

// Значок «J» на доске: только подсказка, что внутри есть ссылка в Jira.
// Сама кнопка перехода — в открытой карточке. Тексты те же, что там.
function jiraKeys(...texts) {
  return jiraLinks(...texts)
    .map((l) => l.key)
    .join(", ");
}

// Подпись «день 2 из 5» у многодневной карточки, у ежедневной — и сколько сделано.
function spanLabel(item) {
  if (item.daily) return `${item.spanIndex}/${item.spanDays} · ✓${item.doneDates.length}`;
  return (item.spanDays || 1) > 1 ? `${item.spanIndex}/${item.spanDays}` : "";
}

// --- «Висит уже который день» ---
// Сколько суток однодневная карточка кочует незакрытой, считает сервер
// (staleDays): дата размещения при переносе меняется, по ней возраст не
// восстановить. Здесь только слова и накал цвета.

function dayWord(n) {
  const tail = n % 100;
  if (tail >= 11 && tail <= 14) return "дней";
  switch (n % 10) {
    case 1:
      return "день";
    case 2:
    case 3:
    case 4:
      return "дня";
    default:
      return "дней";
  }
}

function cardWord(n) {
  const tail = n % 100;
  if (tail >= 11 && tail <= 14) return "карточек";
  switch (n % 10) {
    case 1:
      return "карточка";
    case 2:
    case 3:
    case 4:
      return "карточки";
    default:
      return "карточек";
  }
}

function dateWords(date) {
  if (!date) return "";
  return new Date(date + "T12:00:00").toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
  });
}

// Чем дольше висит, тем громче: сутки — напоминание, двое — уже неприятно,
// от четырёх дней карточка горит красным.
function staleOf(item) {
  const days = item?.staleDays || 0;
  if (days < 1) return null;
  const since = dateWords(item.firstDate);
  const tone = days >= 4 ? "bad" : days >= 2 ? "hot" : "warn";
  const label =
    days === 1
      ? "висит со вчера — так и не закрыта"
      : `не закрыта ${days} ${dayWord(days)} — с ${since}`;
  return { days, tone, label, since };
}

// Сводка в шапке доски: сколько дел тянется с прошлых дней и сколько висит
// самое старое. Одна строка, чтобы это было видно раньше, чем начнёшь листать.
const staleSummary = computed(() => {
  const list = props.items.filter((i) => (i.staleDays || 0) >= 1);
  if (!list.length) return null;
  const max = list.reduce((m, i) => Math.max(m, i.staleDays || 0), 0);
  return {
    count: list.length,
    max,
    tone: max >= 4 ? "bad" : max >= 2 ? "hot" : "warn",
  };
});

// --- Награда за закрытие ---

const soundOn = ref(localStorage.getItem("wsCheerSound") !== "0");
watch(soundOn, (v) => localStorage.setItem("wsCheerSound", v ? "1" : "0"));

const popped = ref(new Set());
const allDoneBanner = ref(false);
let audio = null;

// Два коротких синуса вместо файла: звук закрытия должен быть мгновенным и
// ничего не весить, а не тянуться сетью в тот момент, когда его ждут.
function chime(high = false) {
  if (!soundOn.value) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const base = high ? [660, 990, 1320] : [880, 1320];
    base.forEach((freq, i) => {
      const at = audio.currentTime + i * 0.09;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.09, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.55);
    });
  } catch {
    // Звук — приятный бонус, а не условие работы страницы.
  }
}

function burst(el, big = false) {
  const rect = el?.getBoundingClientRect();
  const origin = rect
    ? {
        x: (rect.left + rect.width / 2) / window.innerWidth,
        y: (rect.top + rect.height / 2) / window.innerHeight,
      }
    : { y: 0.55 };
  confetti({
    particleCount: big ? 160 : 70,
    spread: big ? 100 : 66,
    startVelocity: big ? 42 : 30,
    scalar: big ? 1.1 : 0.9,
    ticks: big ? 200 : 140,
    colors: AUTUMN_COLORS,
    origin,
  });
}

function celebrate(id, el) {
  burst(el);
  chime();
  const next = new Set(popped.value);
  next.add(id);
  popped.value = next;
  setTimeout(() => {
    const rest = new Set(popped.value);
    rest.delete(id);
    popped.value = rest;
  }, 700);
}

// Полностью закрытый день отмечаем один раз, а не на каждой перерисовке.
let dayWasClosed = null;
watch(
  [done, total],
  ([d, t]) => {
    const closed = t > 0 && d === t;
    if (dayWasClosed === null) {
      dayWasClosed = closed;
      return;
    }
    if (closed && !dayWasClosed) {
      allDoneBanner.value = true;
      burst(null, true);
      chime(true);
      setTimeout(() => (allDoneBanner.value = false), 6000);
    }
    dayWasClosed = closed;
  },
  { immediate: true },
);

function toggleDone(item, event) {
  event.stopPropagation();
  const next = item.status === "done" ? "todo" : "done";
  if (next === "done") celebrate(item.id, event.currentTarget.closest(".ovw-card"));
  emit("move", { id: item.id, status: next, order: orderAfterDrop(item.id, next, null) });
}

// --- Перетаскивание ---

// Свой драг на pointer-событиях, а не HTML5 drag-and-drop: последний не
// существует для пальца, а доску открывают и с телефона.
// board — вся доска вместе с колонкой «Завтра» (по ней ищем цель броска),
// strip — прокручиваемая лента колонок статусов.
const board = ref(null);
const strip = ref(null);
const drag = ref(null);
let pending = null;

// kind: "item" — карточка дня, "sub" — подзадача с главной страницы.
function pointerDown(event, item, kind = "item") {
  if (event.button > 0) return;
  if (event.target.closest?.(".ovw-nodrag")) return;
  const card = event.currentTarget;
  const rect = card.getBoundingClientRect();
  pending = {
    item,
    kind,
    card,
    dead: false,
    startX: event.clientX,
    startY: event.clientY,
    dx: event.clientX - rect.left,
    dy: event.clientY - rect.top,
    width: rect.width,
    touch: event.pointerType === "touch",
    at: Date.now(),
    hold: null,
  };
  // Пальцем страницу ещё и листают, поэтому там драг начинается с удержания.
  if (pending.touch) {
    const started = pending;
    started.hold = setTimeout(() => {
      if (pending === started) beginDrag(started.startX, started.startY);
    }, 260);
  }
  window.addEventListener("pointermove", pointerMove);
  window.addEventListener("pointerup", pointerUp);
  window.addEventListener("pointercancel", pointerUp);
  window.addEventListener("touchmove", blockScroll, { passive: false });
}

function blockScroll(event) {
  if (drag.value) event.preventDefault();
}

function beginDrag(x, y) {
  if (!pending || pending.dead || drag.value) return;
  clearTimeout(pending.hold);
  const item = pending.item;
  const sub = pending.kind === "sub";
  drag.value = {
    id: item.id,
    kind: pending.kind,
    title: item.title,
    emoji: sub ? "" : item.emoji,
    color: (sub ? item.parentColor || item.color : item.color) || "#1767fd",
    width: Math.min(300, pending.width),
    dx: Math.min(pending.dx, 280),
    dy: Math.min(pending.dy, 40),
    from: sub ? item.column : item.status,
    over: null,
    beforeId: null,
    slot: undefined, // плашка «до …» под курсором, если колонка с плашками
    x,
    y,
  };
  document.body.style.userSelect = "none";
  navigator.vibrate?.(12);
}

function pointerMove(event) {
  if (!pending || pending.dead) return;
  const dist = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
  if (!drag.value) {
    // Палец поехал раньше, чем сработало удержание, — это скролл, не драг.
    if (pending.touch) {
      if (dist > 10) {
        clearTimeout(pending.hold);
        pending.dead = true;
      }
      return;
    }
    if (dist < 6) return;
    beginDrag(event.clientX, event.clientY);
    if (!drag.value) return;
  }
  drag.value.x = event.clientX;
  drag.value.y = event.clientY;
  updateTarget(event.clientX, event.clientY);
  edgeScroll(event.clientX);
}

// Колонку выбираем по горизонтали, а не по тому, что физически под курсором:
// колонки высотой в свои карточки, и бросок влево на уровне десятой карточки
// попадал мимо короткой колонки — в пустоту под ней.
function columnAt(x, y) {
  const el = board.value;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  // Ушли выше или ниже доски — это уже не перенос, а отмена.
  if (y < rect.top - 40 || y > rect.bottom + 40) return null;

  const columns = Array.from(el.querySelectorAll("[data-status]"));
  // Прямое попадание внутрь колонки сильнее любых прикидок по горизонтали:
  // на узком экране «Завтра» лежит не сбоку, а под лентой статусов, и по
  // одному x её от них не отличить.
  for (const column of columns) {
    const box = column.getBoundingClientRect();
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return column;
  }

  let nearest = null;
  let bestDistance = Infinity;
  for (const column of columns) {
    const box = column.getBoundingClientRect();
    if (x >= box.left && x <= box.right) return column;
    const distance = x < box.left ? box.left - x : x - box.right;
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = column;
    }
  }
  return nearest; // в зазоре между колонками и по краям доски — ближайшая
}

function updateTarget(x, y) {
  const column = columnAt(x, y);
  if (!column) {
    drag.value.over = null;
    drag.value.beforeId = null;
    return;
  }
  drag.value.over = column.dataset.status;
  const notDragged = (c) => c.dataset.cardId !== drag.value.id;

  // В колонке с плашками цель — плашка: последняя, чей верх выше курсора.
  // Место внутри неё ищем только среди её карточек; бросили ниже всех —
  // встаёт перед первой карточкой следующих плашек, чтобы порядок не прыгал.
  const sections = Array.from(column.querySelectorAll("[data-slot]"));
  let scope = column;
  drag.value.slot = undefined;
  if (sections.length) {
    let index = 0;
    sections.forEach((s, i) => {
      if (y >= s.getBoundingClientRect().top) index = i;
    });
    const raw = sections[index].dataset.slot;
    drag.value.slot = raw === SLOT_NONE ? SLOT_NONE : Number(raw);
    scope = sections[index];
    const after = sections
      .slice(index + 1)
      .flatMap((s) => Array.from(s.querySelectorAll("[data-card-id]")))
      .find(notDragged);
    drag.value.beforeId = after ? after.dataset.cardId : null;
  } else {
    drag.value.beforeId = null;
  }

  const cards = Array.from(scope.querySelectorAll("[data-card-id]")).filter(notDragged);
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) {
      drag.value.beforeId = card.dataset.cardId;
      break;
    }
  }
}

function edgeScroll(x) {
  const el = strip.value;
  if (!el || el.scrollWidth <= el.clientWidth) return;
  const rect = el.getBoundingClientRect();
  if (x < rect.left + 70) el.scrollLeft -= 16;
  else if (x > rect.right - 70) el.scrollLeft += 16;
}

function pointerUp(event) {
  window.removeEventListener("pointermove", pointerMove);
  window.removeEventListener("pointerup", pointerUp);
  window.removeEventListener("pointercancel", pointerUp);
  window.removeEventListener("touchmove", blockScroll);
  document.body.style.userSelect = "";

  const started = pending;
  pending = null;
  if (started?.hold) clearTimeout(started.hold);

  const state = drag.value;
  drag.value = null;
  if (!state) {
    const moved = Math.hypot(event.clientX - started?.startX, event.clientY - started?.startY);
    if (started && !started.dead && moved < 8 && Date.now() - started.at < 900) {
      emit(started.kind === "sub" ? "open-sub" : "open", started.item.id);
    }
    return;
  }
  if (!state.over) return;
  if (state.over === NEXT) {
    if (state.kind === "sub") deferSub(started.item);
    else deferItem(state.id);
    return;
  }
  // Бросили в другую плашку — сменился срок.
  const toSlot =
    state.slot !== undefined &&
    state.slot !== cardSlot(state.kind === "sub" ? { sub: started.item } : { item: started.item });

  if (state.kind === "sub") {
    // «Без срока» — верхняя плашка «В работе», и бросок из соседней колонки
    // часто приходится на неё. Подзадача от этого только меняет колонку, а
    // срок оставляет: снять его у подзадачи с главной нельзя.
    const keepDeadline = toSlot && state.slot === SLOT_NONE;
    if (keepDeadline && state.over === state.from) {
      subError.value = "у подзадачи с главной срок обязателен — положите её в плашку";
      return;
    }
    let moved = Promise.resolve();
    if (state.over !== state.from) {
      moved = moveSub(started.item, state.over, started?.card);
      // В колонку без статуса на главной («Отменено») moveSub подзадачу не
      // пустит — тогда и порядок не трогаем, она остаётся на своём месте.
      if (state.over === "dropped" || !statusForColumn(state.over)) return;
    }
    // Срок — только после статуса: сервер сохраняет задачу целиком, и срок,
    // ушедший параллельно, возвращал подзадаче прежний статус.
    if (toSlot && !keepDeadline) {
      moved.then(() => setSubSlot(started.item, state.slot)).then((ok) => ok && emit("refresh"));
    }
    emit("reorder", { order: orderAfterDrop(state.id, state.over, state.beforeId) });
    return;
  }
  if (state.over === "done") celebrate(state.id, started?.card);
  emit("move", {
    id: state.id,
    status: state.over,
    order: orderAfterDrop(state.id, state.over, state.beforeId),
    ...(toSlot ? { deadline: slotDeadline(state.slot) } : {}),
  });
}

onMounted(() => {
  clock = setInterval(() => {
    nowMin.value = minutesNow();
    nowTs.value = Date.now();
  }, 30000);
});

// Плашки проверяем при открытии, с каждым тиком часов и после перезагрузки дня.
watch(
  [nowMin, () => props.items, () => props.mainSubtasks, slotMinutes, () => props.isToday],
  burnSlots,
  { immediate: true },
);

onBeforeUnmount(() => {
  clearInterval(clock);
  window.removeEventListener("pointermove", pointerMove);
  window.removeEventListener("pointerup", pointerUp);
  window.removeEventListener("pointercancel", pointerUp);
  window.removeEventListener("touchmove", blockScroll);
  document.body.style.userSelect = "";
});
</script>

<template>
  <div class="ovw">
    <div v-if="focus || note" class="ovw-day">
      <h2 v-if="focus" class="ovw-focus">🎯 {{ focus }}</h2>
      <MarkdownView v-if="note" :text="note" class="ovw-note" />
    </div>

    <div class="ovw-bar">
      <div class="ovw-ring" :style="{ '--p': percent }">
        <svg viewBox="0 0 44 44">
          <circle class="ovw-ring-bg" cx="22" cy="22" r="18" />
          <circle
            class="ovw-ring-fg"
            cx="22"
            cy="22"
            r="18"
            :stroke-dasharray="`${(percent / 100) * 113} 113`"
          />
        </svg>
        <span>{{ percent }}<i>%</i></span>
      </div>

      <div class="ovw-bar-text">
        <b>{{ done }} из {{ total }}</b>
        <span v-if="left">осталось {{ left }} — доведём до нуля</span>
        <span v-else-if="total" class="ok">день закрыт целиком 🍂</span>
        <span v-else>карточек пока нет</span>
      </div>

      <div class="ovw-bar-actions">
        <button class="ovw-tool" title="Выстроить карточки по времени" @click="emit('sort')">
          🕐 По времени
        </button>
        <button class="ovw-tool" @click="emit('add')">＋ Задача</button>
        <button
          class="ovw-tool icon"
          :class="{ off: !soundOn }"
          :title="soundOn ? 'Звук закрытия включён' : 'Звук закрытия выключен'"
          @click="soundOn = !soundOn"
        >
          {{ soundOn ? "🔔" : "🔕" }}
        </button>
      </div>
    </div>

    <div v-if="allDoneBanner" class="ovw-alldone">🎃 Всё закрыто. День твой.</div>

    <div v-if="subError" class="ovw-alert">{{ subError }}</div>

    <div v-if="blockersTotal" class="ovw-alert ovw-blockers">
      <button class="ovw-blockers-head" @click="toggleBlockers">
        <span>🚧 Открытых блокеров сегодня: <b>{{ blockersTotal }}</b></span>
        <span class="ovw-alert-dim">{{ blockersOpen ? "свернуть ▴" : "показать ▾" }}</span>
      </button>

      <template v-if="blockersOpen">
        <div v-if="blockersError">{{ blockersError }}</div>
        <div
          v-for="b in dayBlockers"
          :key="b.source + b.id"
          class="ovw-blocker"
          title="Открыть карточку"
          @click="b.open()"
        >
          <div class="ovw-blocker-body">
            <div class="ovw-blocker-text">{{ b.text }}</div>
            <div class="ovw-alert-dim">{{ b.place }} · висит {{ blockerAgeLabel(b.ageHours) }}</div>
          </div>
          <button
            class="ovw-tool"
            :disabled="resolvingBlocker === b.id"
            @click.stop="dropBlocker(b)"
          >
            Снят
          </button>
        </div>
        <router-link to="/blockers" class="ovw-blockers-all">
          Все открытые блокеры и напоминания<template
            v-if="allBlockers.length > dayBlockers.length"
          > · ещё {{ allBlockers.length - dayBlockers.length }} не на этой доске</template> →
        </router-link>
      </template>
    </div>

    <div v-if="staleSummary" class="ovw-alert stale" :class="staleSummary.tone">
      🔁 С прошлых дней висит: <b>{{ staleSummary.count }}</b>
      {{ cardWord(staleSummary.count) }}
      <span class="ovw-alert-dim">
        — самая старая не закрыта {{ staleSummary.max }} {{ dayWord(staleSummary.max) }}.
        Закройте её первой или отмените: она уже не про сегодня.
      </span>
    </div>

    <div v-if="projects.length > 1" class="ovw-projects">
      <button class="ovw-project" :class="{ on: activeProject === null }" @click="pickedProject = null">
        Все проекты
      </button>
      <button
        v-for="p in projects"
        :key="p.title"
        class="ovw-project"
        :class="{ on: activeProject === p.title }"
        :style="{ '--project': p.color }"
        @click="pickedProject = activeProject === p.title ? null : p.title"
      >
        <span v-if="p.sticker">{{ p.sticker }}</span>
        <span v-else class="ovw-project-dot"></span>
        <span class="ovw-project-title">{{ p.title || "Без проекта" }}</span>
        <b>{{ p.open }}</b>
      </button>
    </div>

    <p class="ovw-hint">
      Перетащите карточку в другую колонку — на телефоне удержите её пальцем.
      Не успеваете — бросьте в «{{ nextTitle }}».
    </p>

    <div class="ovw-boards" ref="board">
    <div class="ovw-board" ref="strip">
      <section
        v-for="g in groups"
        :key="g.key"
        class="ovw-col"
        :class="{ hot: drag?.over === g.key }"
        :data-status="g.key"
      >
        <div class="ovw-col-head" :style="{ '--status': STATUS_META[g.key].color }">
          <span class="ovw-col-dot"></span>
          {{ g.title }}
          <span class="ovw-col-count">{{ g.cards.length }}</span>
          <button
            v-if="g.key === 'doing'"
            class="ovw-tslot-gear"
            title="Плашки «до …»: сколько их и до какого часа"
            @click="openSlotEditor"
          >
            ⏱
          </button>
        </div>

        <div
          v-if="!g.cards.length && drag?.over !== g.key && sectionsOf(g)[0].key === null"
          class="ovw-col-empty"
        >
          {{ EMPTY_HINT[g.key] || "пусто" }}
        </div>

        <!-- Колонка — один список: подзадачи с главной вперемешку с карточками
             дня. Подзадача — не карточка дня (её срок просто упирается в этот
             день), поэтому она выделена, но двигается так же: куда поставил,
             там и стоит. -->
        <!-- В «В работе» карточки разложены по плашкам «до …»: плашка — это
             срок. Остальные колонки — одна секция без заголовка. -->
        <div
          v-for="sec in sectionsOf(g)"
          :key="g.key + '-' + sec.key"
          class="ovw-tslot"
          :class="[
            sec.key === null ? 'plain' : sec.state,
            { hot: drag?.over === g.key && drag.slot === sec.key, none: sec.key === SLOT_NONE },
          ]"
          :data-slot="sec.key === null ? undefined : sec.key"
        >
          <div v-if="sec.title" class="ovw-tslot-head">
            <span class="ovw-tslot-title">{{ sec.state === "burnt" ? "🔥 " : "" }}{{ sec.title }}</span>
            <span v-if="sec.label" class="ovw-tslot-label">{{ sec.label }}</span>
            <span class="ovw-tslot-count">{{ sec.cards.length || "" }}</span>
          </div>
          <div
            v-if="sec.title && !sec.cards.length"
            class="ovw-tslot-empty"
          >
            {{
              sec.state === "burnt"
                ? "сгорела — всё уехало дальше"
                : sec.key === SLOT_NONE
                  ? "без срока — сюда, чтобы снять срок"
                  : "перетащите сюда"
            }}
          </div>
        <template v-for="card in sec.cards" :key="(card.sub ? 'sub-' : '') + card.id">
          <div
            v-if="
              drag &&
              drag.over === g.key &&
              drag.beforeId === card.id &&
              (drag.slot === undefined || drag.slot === sec.key)
            "
            class="ovw-slot"
          ></div>

          <article
            v-if="card.sub"
            class="ovw-sub"
            :class="{
              muted: card.sub.done,
              pop: popped.has(card.sub.id),
              ghosted: drag?.id === card.sub.id,
              future: subDue(card.sub).offset > 0,
              'due-soon': subDue(card.sub).tone === 'soon',
              'due-over': subDue(card.sub).tone === 'bad',
            }"
            :style="{ '--accent': projectOf(card).color }"
            :data-card-id="card.sub.id"
            @pointerdown="pointerDown($event, card.sub, 'sub')"
          >
            <ProjectBand :project="projectOf(card)" class="ovw-band">
              <span v-if="card.sub.parentIsGlobal" title="Глобальная задача">★</span>
              <span
                class="ovw-sub-flag due"
                :class="{
                  soon: subDue(card.sub).tone === 'soon',
                  bad: subDue(card.sub).tone === 'bad',
                  later: subDue(card.sub).tone === 'later',
                }"
              >
                {{ subDue(card.sub).label }}
              </span>
            </ProjectBand>

            <div class="ovw-sub-top">
              <button
                class="ovw-check ovw-nodrag"
                :class="{ on: card.sub.done }"
                :title="card.sub.done ? 'Открыть заново' : 'Закрыть подзадачу'"
                @click="toggleSub(card.sub, $event)"
              >
                <span v-if="card.sub.done">✓</span>
              </button>
              <span class="ovw-sub-title">{{ card.sub.title }}</span>
            </div>

            <div class="ovw-sub-meta">
              <span v-if="card.sub.linkedItemId" class="ovw-sub-flag dupe" title="В этом дне уже есть карточка, привязанная к этой подзадаче">
                дубль карточки
              </span>
              <span
                v-if="ownStatus(card.sub)"
                class="ovw-sub-status"
                :style="{ borderColor: card.sub.statusColor, color: card.sub.statusColor }"
              >
                {{ card.sub.statusName }}
              </span>
              <span v-if="card.sub.checksTotal" class="ovw-sub-status">
                ☑ {{ card.sub.checksDone }}/{{ card.sub.checksTotal }}
              </span>
              <span v-if="card.sub.openBlockers" class="ovw-sub-blockers">🚧 {{ card.sub.openBlockers }}</span>
              <div class="ovw-tools">
                <span
                  v-if="jiraKeys(card.sub.title)"
                  class="ovw-jira"
                  :title="'Есть ссылка в Jira: ' + jiraKeys(card.sub.title)"
                >J</span>
                <span class="ovw-mode ovw-nodrag" :class="{ set: card.sub.workMode }">
                  <button
                    class="ai"
                    :class="{ on: card.sub.workMode === 'ai' }"
                    title="Делаю с ИИ"
                    @click="pickMode('tasks', card.sub, 'ai', $event)"
                  >🤖</button>
                  <button
                    class="manual"
                    :class="{ on: card.sub.workMode === 'manual' }"
                    title="Делаю руками"
                    @click="pickMode('tasks', card.sub, 'manual', $event)"
                  >✋</button>
                </span>
                <button
                  v-if="card.sub.linkedItemId"
                  class="ovw-sub-move ovw-nodrag"
                  title="Схлопнуть с карточкой дня: останется одна задача"
                  @click="collapseSub(card.sub, $event)"
                >
                  ⇲
                </button>
                <button
                  v-else
                  class="ovw-sub-move ovw-nodrag"
                  title="Сделать карточкой этого дня"
                  @click="subToDay(card.sub, $event)"
                >
                  ＋
                </button>
              </div>
            </div>
          </article>
          <article
            v-else
            class="ovw-card"
            :class="{
              muted: card.item.status === 'done' || card.item.status === 'dropped',
              ghosted: drag?.id === card.item.id,
              pop: popped.has(card.item.id),
              live: timeOf(card.item)?.tone === 'live',
              late: timeOf(card.item)?.tone === 'late',
              'due-soon': itemUrgency(card.item)?.tone === 'soon',
              'due-over': itemUrgency(card.item)?.tone === 'over',
            }"
            :style="{ '--accent': projectOf(card)?.color || card.item.color || '#1767fd' }"
            :data-card-id="card.item.id"
            @pointerdown="pointerDown($event, card.item)"
          >
            <ProjectBand v-if="projectOf(card)" :project="projectOf(card)" class="ovw-band" />

            <div class="ovw-card-top">
              <button
                class="ovw-check ovw-nodrag"
                :class="{ on: card.item.status === 'done' }"
                :title="card.item.status === 'done' ? 'Вернуть в план' : 'Закрыть карточку'"
                @click="toggleDone(card.item, $event)"
              >
                <span v-if="card.item.status === 'done'">✓</span>
              </button>
              <span class="ovw-card-title">
                <span v-if="card.item.emoji" class="ovw-card-emoji">{{ card.item.emoji }}</span
                >{{ card.item.title }}
              </span>
              <span v-if="card.item.priority" class="ovw-card-prio">{{ "!".repeat(card.item.priority) }}</span>
            </div>

            <div v-if="timeOf(card.item)" class="ovw-when" :class="timeOf(card.item).tone">
              <div class="ovw-when-row">
                <span class="ovw-when-time">{{ timeOf(card.item).start }}</span>
                <template v-if="timeOf(card.item).end">
                  <span class="ovw-when-dash">→</span>
                  <span class="ovw-when-time end">{{ timeOf(card.item).end }}</span>
                </template>
                <span v-if="timeOf(card.item).dur" class="ovw-when-dur">{{ timeOf(card.item).dur }}</span>
                <span v-if="timeOf(card.item).rel" class="ovw-when-rel">{{ timeOf(card.item).rel }}</span>
              </div>
              <div class="ovw-track">
                <div
                  class="ovw-track-seg"
                  :style="{ left: timeOf(card.item).left + '%', width: timeOf(card.item).width + '%' }"
                ></div>
                <div v-if="isToday" class="ovw-track-now" :style="{ left: nowPos + '%' }"></div>
              </div>
            </div>

            <div v-if="card.item.tags?.length" class="ovw-card-tags">
              <span
                v-for="t in card.item.tags"
                :key="t.id"
                class="ovw-tag"
                :style="{ borderColor: t.color, color: t.color }"
              >
                {{ t.name }}
              </span>
            </div>

            <p v-if="excerpt(card.item)" class="ovw-card-excerpt">{{ excerpt(card.item) }}</p>

            <div v-if="checkProgress(card.item)" class="ovw-card-checks">
              <div class="ovw-card-bar">
                <div
                  class="ovw-card-bar-fill"
                  :style="{ width: checkProgress(card.item).percent + '%' }"
                ></div>
              </div>
              <span class="ovw-card-bar-label">
                {{ checkProgress(card.item).done }}/{{ checkProgress(card.item).total }}
              </span>
            </div>

            <div v-if="card.item.openBlockers" class="ovw-card-blocked">
              🚧 заблокировано — {{ card.item.openBlockers }}
            </div>

            <!-- Карточка кочует из дня в день незакрытой: напоминаем об этом
                 прямо в ней, счётчик дней ведёт сервер от первого дня. -->
            <div
              v-if="staleOf(card.item)"
              class="ovw-card-stale"
              :class="staleOf(card.item).tone"
              :title="`Впервые запланирована ${staleOf(card.item).since}`"
            >
              🔁 {{ staleOf(card.item).label }}
            </div>

            <!-- Схлопнутая подзадача: отдельной строкой на доске её нет, но
                 видно, что карточка — это она, и можно развернуть обратно. -->
            <div
              v-for="t in collapsedTasks(card.item)"
              :key="'col-' + t.id"
              class="ovw-card-collapsed"
            >
              <span class="ovw-card-collapsed-text" :title="t.parentTitle ? t.parentTitle + ' → ' + t.title : t.title">
                ⇲ подзадача: {{ t.title }}
              </span>
              <button
                class="ovw-card-collapsed-btn ovw-nodrag"
                title="Развернуть обратно: подзадача снова встанет на доску отдельно"
                @click="expandTask(card.item, t, $event)"
              >
                развернуть
              </button>
            </div>

            <div
              v-for="t in (card.item.tasks || []).filter((x) => x.openBlockers > 0)"
              :key="t.id"
              class="ovw-card-blocked"
            >
              🚧 {{ t.title }} — {{ t.openBlockers }}
            </div>

            <div class="ovw-card-meta">
              <span
                v-if="deadlineLabel(card.item)"
                class="ovw-chip due"
                :class="{ bad: isOverdue(card.item), soon: itemUrgency(card.item)?.tone === 'soon' }"
              >
                ⏳ {{ itemUrgency(card.item)?.label || deadlineLabel(card.item) }}
              </span>
              <span v-if="card.item.estimateMinutes" class="ovw-chip">
                {{ humanMinutes(card.item.estimateMinutes) }}
              </span>
              <span v-if="card.item.links?.length" class="ovw-chip">🌐 {{ card.item.links.length }}</span>
              <span v-if="card.item.notes?.length" class="ovw-chip">🗒 {{ card.item.notes.length }}</span>
              <span v-if="card.item.files?.length" class="ovw-chip">📎 {{ card.item.files.length }}</span>
              <span v-if="card.item.tasks?.length" class="ovw-chip">🔗 {{ card.item.tasks.length }}</span>
              <span
                v-if="spanLabel(card.item)"
                class="ovw-chip span"
                :title="`${card.item.daily ? 'Каждый день' : 'Многодневная'}: ${card.item.spanStart} — ${card.item.spanEnd}`"
              >
                {{ card.item.daily ? "🔂" : "⧉" }} {{ spanLabel(card.item) }}
              </span>
              <span
                v-if="card.item.autoCarry"
                class="ovw-chip carry"
                :title="
                  card.item.carryCount
                    ? `Переносится, пока не закрою. Уже ${card.item.carryCount}×`
                    : 'Переносится, пока не закрою'
                "
              >
                ↻<template v-if="card.item.carryCount"> {{ card.item.carryCount }}</template>
              </span>
              <div class="ovw-tools">
                <span
                  v-if="jiraKeys(card.item.title, ...(card.item.tasks || []).map((t) => t.title))"
                  class="ovw-jira"
                  :title="
                    'Есть ссылка в Jira: ' +
                    jiraKeys(card.item.title, ...(card.item.tasks || []).map((t) => t.title))
                  "
                >J</span>
                <span class="ovw-mode ovw-nodrag" :class="{ set: card.item.workMode }">
                  <button
                    class="ai"
                    :class="{ on: card.item.workMode === 'ai' }"
                    title="Делаю с ИИ"
                    @click="pickMode('items', card.item, 'ai', $event)"
                  >🤖</button>
                  <button
                    class="manual"
                    :class="{ on: card.item.workMode === 'manual' }"
                    title="Делаю руками"
                    @click="pickMode('items', card.item, 'manual', $event)"
                  >✋</button>
                </span>
                <button
                  v-if="!card.item.daily"
                  class="ovw-card-carry ovw-nodrag"
                  :class="{ on: card.item.autoCarry }"
                  :disabled="carryBusy.has(card.item.id)"
                  :title="
                    card.item.autoCarry
                      ? 'Переносится на следующий день, пока не закрою — выключить'
                      : 'Переносить на следующий день, пока не закрою'
                  "
                  @click="toggleCarry(card.item, $event)"
                >
                  ↻
                </button>
              </div>
            </div>
          </article>
        </template>
          <div
            v-if="
              sec.key !== null &&
              drag?.over === g.key &&
              drag.slot === sec.key &&
              !sec.cards.some((c) => c.id === drag.beforeId)
            "
            class="ovw-slot"
          ></div>
        </div>

        <div
          v-if="drag && drag.over === g.key && drag.beforeId === null && drag.slot === undefined"
          class="ovw-slot"
        ></div>

      </section>
      </div>

      <!-- Шестая колонка — не статус, а следующий день: сюда сбрасывают всё,
           что сегодня не успевается. Стоит отдельно от ленты статусов и уже
           её: это выход из дня, а не ещё одно его состояние. -->
      <div class="ovw-side">
      <section
        class="ovw-col"
        :class="{ hot: drag?.over === NEXT }"
        :data-status="NEXT"
      >
        <div class="ovw-col-head" :style="{ '--status': '#a78bfa' }">
          <span class="ovw-col-dot"></span>
          {{ nextTitle }}
          <span class="ovw-col-count">{{ tomorrow.length }}</span>
        </div>

        <button
          class="ovw-next-due"
          :class="{ on: shiftDue }"
          :title="
            shiftDue
              ? 'Дедлайн переезжает вместе с карточкой, время суток остаётся прежним'
              : 'Дедлайн остаётся на сегодня — просрочка будет видна'
          "
          @click="shiftDue = !shiftDue"
        >
          {{ shiftDue ? "☑" : "☐" }} срок тоже на {{ nextTitle.toLowerCase() }}
        </button>

        <div v-if="drag?.over === NEXT" class="ovw-slot"></div>
        <div v-else-if="!tomorrow.length" class="ovw-col-empty">
          сюда — то, что не успеваю
        </div>

        <article
          v-for="t in tomorrow"
          :key="t.id"
          class="ovw-next-card"
          :style="{ '--accent': t.color || '#1767fd' }"
        >
          <span class="ovw-next-title">
            <span v-if="t.emoji">{{ t.emoji }} </span>{{ t.title || "без названия" }}
          </span>
          <span v-if="t.priority" class="ovw-next-prio">{{ "!".repeat(t.priority) }}</span>
          <button
            class="ovw-next-back"
            title="Вернуть в этот день"
            @click="emit('undefer', { id: t.id, shiftDeadline: shiftDue })"
          >
            ↩
          </button>
        </article>
      </section>

      <section class="ovw-col" :class="{ hot: drag?.over === 'shelved' }" data-status="shelved">
        <button
          class="ovw-col-head ovw-shelf-head"
          :style="{ '--status': STATUS_META.shelved.color }"
          :title="shelfOpen ? 'Свернуть' : 'Показать'"
          @click="shelfOpen = !shelfOpen"
        >
          <span class="ovw-col-dot"></span>
          Отложено
          <span class="ovw-col-count">{{ shelvedCount }} {{ shelfOpen ? "▾" : "▸" }}</span>
        </button>

        <div v-if="drag?.over === 'shelved'" class="ovw-slot"></div>
        <div v-else-if="!shelvedCount" class="ovw-col-empty">сюда — то, что пока не делаю</div>

        <template v-if="shelfOpen">
          <article
            v-for="sub in shelved.subtasks"
            :key="sub.id"
            class="ovw-next-card open"
            :style="{ '--accent': projectOfSub(sub).color }"
            @click="emit('open-sub', sub.id)"
          >
            <span class="ovw-next-title">
              <span class="ovw-next-project">{{ sub.parentSticker }} {{ sub.parentTitle }}</span>
              {{ sub.title }}
            </span>
            <button class="ovw-next-back" title="Вернуть в план этого дня" @click.stop="returnSub(sub)">↩</button>
          </article>
          <article
            v-for="item in shelved.items"
            :key="item.id"
            class="ovw-next-card open"
            :style="{ '--accent': item.color || '#1767fd' }"
            @click="emit('open-shelved', item)"
          >
            <span class="ovw-next-title">
              <span v-if="item.emoji">{{ item.emoji }} </span>{{ item.title || "без названия" }}
            </span>
            <button
              class="ovw-next-back"
              title="Вернуть в план этого дня"
              @click.stop="emit('unshelve', item.id)"
            >↩</button>
          </article>
        </template>
      </section>
      </div>
    </div>

    <div v-if="!items.length" class="ovw-empty">
      <p>Карточек на этот день пока нет.</p>
      <button class="ovw-add" @click="emit('add')">+ Создать задачу</button>
    </div>

    <!-- Настройка плашек: набор времён и на что он действует. Правило поуже
         бьёт правило пошире: «только сегодня» → «эта неделя» → «каждый
         четверг» → «всегда». -->
    <div v-if="slotEditor" class="ovw-tse-overlay" @click.self="slotEditor = null">
      <div class="ovw-tse">
        <div class="ovw-tse-head">
          <b>⏱ Плашки «до …»</b>
          <button class="ovw-tse-x" @click="slotEditor = null">✕</button>
        </div>
        <p class="ovw-tse-hint">
          Сейчас на этот день — {{ SCOPE_SOURCE[slots?.scope || "default"] }}.
          Карточка в плашке — это срок. Время плашки прошло — она сгорает, а всё
          незакрытое уезжает в следующую.
        </p>

        <div class="ovw-tse-times">
          <span v-for="m in slotEditor.minutes" :key="m" class="ovw-tse-chip">
            {{ slotTitle(m) }}
            <button title="Убрать" @click="removeSlotTime(m)">✕</button>
          </span>
          <span v-if="!slotEditor.minutes.length" class="ovw-tse-none">
            без плашек — «В работе» станет одним списком
          </span>
        </div>

        <div class="ovw-tse-add">
          <input v-model="slotEditor.time" type="time" class="ovw-tse-input" @keydown.enter="addSlotTime" />
          <button class="ovw-tool" @click="addSlotTime">＋ плашка</button>
          <button class="ovw-tool" title="До 10, 14, 18, 23" @click="slotEditor.minutes = [...DEFAULT_SLOTS]">
            стандартные
          </button>
        </div>

        <div class="ovw-tse-scopes">
          <label v-for="s in slotScopes" :key="s.key" class="ovw-tse-scope">
            <input v-model="slotEditor.scope" type="radio" :value="s.key" />
            {{ s.label }}
            <button
              v-if="slots?.defined?.includes(s.key)"
              class="ovw-tse-reset"
              :disabled="slotEditor.busy"
              title="Убрать это правило — будет действовать более общее"
              @click.prevent="resetSlotScope(s.key)"
            >
              сбросить
            </button>
          </label>
        </div>

        <div v-if="slotEditor.error" class="ovw-alert">{{ slotEditor.error }}</div>

        <div class="ovw-tse-actions">
          <button class="ovw-tool" @click="slotEditor = null">Отмена</button>
          <button class="ovw-tool primary" :disabled="slotEditor.busy" @click="saveSlots">Сохранить</button>
        </div>
      </div>
    </div>

    <div
      v-if="drag"
      class="ovw-ghost"
      :style="{
        width: drag.width + 'px',
        transform: `translate(${drag.x - drag.dx}px, ${drag.y - drag.dy}px) rotate(-2deg)`,
        '--accent': drag.color,
      }"
    >
      <span v-if="drag.emoji">{{ drag.emoji }} </span>{{ drag.title }}
    </div>
  </div>
</template>

<style scoped>
.ovw {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 40px;
}

.ovw-day {
  background: #1b1d24;
  border: 1px solid #262a36;
  border-radius: 14px;
  padding: 16px 20px;
}

.ovw-focus {
  margin: 0 0 8px;
  font-size: 17px;
  color: #fff;
  font-weight: 600;
}

.ovw-note {
  color: #b7bccb;
  font-size: 13.5px;
  line-height: 1.7;
}

/* --- Полоса прогресса дня --- */

.ovw-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  background: linear-gradient(120deg, #1d1f27, #1a1b22);
  border: 1px solid #2a2d38;
  border-radius: 14px;
  padding: 10px 14px;
}

.ovw-ring {
  position: relative;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
}

.ovw-ring svg {
  width: 44px;
  height: 44px;
  transform: rotate(-90deg);
}

.ovw-ring-bg {
  fill: none;
  stroke: #2a2d38;
  stroke-width: 4;
}

.ovw-ring-fg {
  fill: none;
  stroke: #63c94f;
  stroke-width: 4;
  stroke-linecap: round;
  transition: stroke-dasharray 0.5s ease;
}

.ovw-ring span {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  color: #e8eaf2;
}

.ovw-ring span i {
  font-size: 8px;
  font-style: normal;
  color: #8f95a6;
}

.ovw-bar-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ovw-bar-text b {
  color: #f0f2f7;
  font-size: 15px;
}

.ovw-bar-text span {
  color: #8f95a6;
  font-size: 12px;
}

.ovw-bar-text span.ok {
  color: #8fd97c;
}

.ovw-bar-actions {
  margin-left: auto;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.ovw-tool {
  background: #22242d;
  border: 1px solid #333747;
  color: #cfd3e0;
  border-radius: 9px;
  padding: 7px 12px;
  font-size: 12.5px;
  min-height: 34px;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}

.ovw-tool:hover {
  border-color: #e07b39;
  color: #ffd9b0;
}

.ovw-tool.icon {
  padding: 7px 10px;
}

.ovw-tool.off {
  color: #6e7382;
}

.ovw-alldone {
  background: linear-gradient(90deg, rgba(99, 201, 79, 0.2), rgba(224, 123, 57, 0.12) 70%);
  border: 1px solid rgba(99, 201, 79, 0.45);
  border-radius: 12px;
  padding: 12px 16px;
  color: #d8f5cd;
  font-size: 15px;
  font-weight: 600;
  text-align: center;
  animation: allDone 0.5s ease;
}

@keyframes allDone {
  from {
    transform: scale(0.94);
    opacity: 0;
  }
}

.ovw-alert {
  background: linear-gradient(90deg, rgba(229, 72, 77, 0.18), transparent 70%);
  border: 1px solid #6b2b2e;
  border-left: 3px solid #e5484d;
  border-radius: 10px;
  padding: 10px 14px;
  color: #ffc9cb;
  font-size: 13px;
}

.ovw-blockers {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ovw-blockers-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ovw-blocker {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.25);
  cursor: pointer;
}

.ovw-blocker:hover {
  background: rgba(0, 0, 0, 0.4);
}

.ovw-blocker-body {
  flex: 1;
  min-width: 0;
}

.ovw-blocker-text {
  color: #ffe3e4;
  white-space: pre-wrap;
}

.ovw-blockers-all {
  color: #ffc9cb;
  font-size: 12px;
}

.ovw-hint {
  margin: -4px 0 0;
  color: #5b6070;
  font-size: 11.5px;
}

.ovw-empty {
  color: #7a7f8e;
  text-align: center;
  padding: 40px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  font-size: 13.5px;
}

.ovw-empty p {
  margin: 0;
}

.ovw-add {
  background: #1767fd;
  border: 1px solid #1767fd;
  color: #fff;
  border-radius: 8px;
  padding: 10px 18px;
  cursor: pointer;
  font-size: 13px;
}

/* --- Доска --- */

/* Лента статусов тянется на всю ширину и прокручивается, «Завтра» стоит
   рядом узкой полосой и никуда не уезжает: карточку в неё бросают из любого
   места доски. */
.ovw-boards {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.ovw-board {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(268px, 1fr);
  gap: 14px;
  align-items: start;
  overflow-x: auto;
  padding-bottom: 8px;
}

.ovw-side {
  width: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.ovw-shelf-head {
  width: 100%;
  font-family: inherit;
  cursor: pointer;
}

.ovw-projects {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.ovw-project {
  --project: #8f95a6;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  min-height: 32px;
  padding: 4px 12px;
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--project) 40%, #262a36);
  background: color-mix(in srgb, var(--project) 9%, #1b1d24);
  color: #cfd3e0;
  font-size: 12.5px;
  cursor: pointer;
}

.ovw-project:hover {
  border-color: var(--project);
}

.ovw-project.on {
  background: color-mix(in srgb, var(--project) 34%, #1b1d24);
  border-color: var(--project);
  color: #fff;
}

.ovw-project-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--project);
  flex-shrink: 0;
}

.ovw-project-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ovw-next-due {
  background: #16171d;
  border: 1px dashed #34305a;
  border-radius: 9px;
  color: #6e7382;
  font-size: 11.5px;
  padding: 6px 9px;
  text-align: left;
  cursor: pointer;
}

.ovw-next-due.on {
  color: #c4b5fd;
  border-color: rgba(167, 139, 250, 0.5);
  border-style: solid;
}

/* Завтрашние карточки — только имена: это напоминание о нагрузке следующего
   дня, а не вторая доска. Работают с ними уже в самом дне. */
.ovw-next-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  background: #1a1c23;
  border: 1px solid #262a36;
  border-radius: 11px;
  padding: 8px 8px 8px 13px;
  overflow: hidden;
}

.ovw-next-card::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--accent);
}

.ovw-next-card.open {
  cursor: pointer;
}

.ovw-next-project {
  display: block;
  color: color-mix(in srgb, var(--accent) 45%, #fff);
  font-size: 11.5px;
  font-weight: 700;
}

.ovw-next-title {
  flex: 1;
  color: #b7bccb;
  font-size: 12.5px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.ovw-next-prio {
  color: #e5484d;
  font-size: 11px;
  font-weight: 700;
}

.ovw-next-back {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  border: 1px solid #2f3340;
  background: transparent;
  color: #7a7f8e;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.ovw-next-back:hover {
  border-color: #a78bfa;
  color: #c4b5fd;
}

.ovw-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  border-radius: 14px;
  transition: background 0.15s, box-shadow 0.15s;
}

/* Колонка под курсором с карточкой подсвечивается целиком — так видно, куда
   именно упадёт карточка, ещё до того как отпустишь. */
.ovw-col.hot {
  background: rgba(224, 123, 57, 0.07);
  box-shadow: inset 0 0 0 1px rgba(224, 123, 57, 0.35);
}

.ovw-col-head {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #b7bccb;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 7px 11px;
  background: color-mix(in srgb, var(--status) 12%, #1b1d24);
  border: 1px solid color-mix(in srgb, var(--status) 32%, #262a36);
  border-radius: 10px;
  position: sticky;
  top: 0;
  z-index: 2;
}

.ovw-col-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--status);
  flex-shrink: 0;
}

.ovw-col-count {
  margin-left: auto;
  color: #8f95a6;
  font-weight: 400;
  letter-spacing: 0;
}

.ovw-col-empty {
  color: #4f5461;
  font-size: 12px;
  text-align: center;
  padding: 18px 0;
  border: 1px dashed #262a36;
  border-radius: 12px;
}

/* --- Плашки «до …» в колонке «В работе» --- */

.ovw-tslot {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 6px;
  border: 1px solid #262a36;
  border-radius: 12px;
  background: #17181e;
  transition: background 0.15s, box-shadow 0.15s;
}

/* Колонка без плашек: секция не должна менять раскладку. */
.ovw-tslot.plain {
  display: contents;
}

.ovw-tslot.none {
  border-style: dashed;
  background: transparent;
}

.ovw-tslot.current {
  border-color: rgba(255, 214, 102, 0.55);
  box-shadow: inset 0 0 0 1px rgba(255, 214, 102, 0.18);
}

.ovw-tslot.burnt {
  opacity: 0.55;
}

.ovw-tslot.hot {
  background: rgba(224, 123, 57, 0.1);
  box-shadow: inset 0 0 0 1px rgba(224, 123, 57, 0.5);
  opacity: 1;
}

/* Место вставки в плашке — линия, а не пустая карточка: пустая карточка
   раздвигала плашки под курсором, и бросок в начало «до 12» попадал в ту,
   что выше. Отрицательные поля съедают зазор колонки — раскладка не дрожит. */
.ovw-tslot .ovw-slot {
  height: 2px;
  margin: -6px 0;
  border: none;
  border-radius: 2px;
  background: #e07b39;
}

.ovw-tslot-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 0 4px;
  font-size: 12.5px;
}

.ovw-tslot-title {
  color: #ffd666;
  font-weight: 700;
}

.ovw-tslot.none .ovw-tslot-title,
.ovw-tslot.burnt .ovw-tslot-title {
  color: #8f95a6;
}

.ovw-tslot-label {
  color: #8f95a6;
  font-size: 11.5px;
}

.ovw-tslot.current .ovw-tslot-label {
  color: #ffd666;
}

.ovw-tslot-count {
  margin-left: auto;
  color: #6e7382;
  font-size: 11.5px;
}

.ovw-tslot-empty {
  color: #4f5461;
  font-size: 11.5px;
  text-align: center;
  padding: 6px 0;
}

.ovw-tslot-gear {
  background: none;
  border: none;
  color: #8f95a6;
  cursor: pointer;
  font-size: 14px;
  padding: 0 2px;
  line-height: 1;
}

.ovw-tslot-gear:hover {
  color: #ffd666;
}

.ovw-tse-overlay {
  position: fixed;
  inset: 0;
  z-index: 1300;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.ovw-tse {
  width: min(440px, 100%);
  max-height: 90dvh;
  overflow-y: auto;
  background: #191b21;
  border: 1px solid #2a2d38;
  border-radius: 14px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: #e8eaf2;
}

.ovw-tse-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ovw-tse-x {
  background: none;
  border: none;
  color: #8f95a6;
  cursor: pointer;
  font-size: 15px;
}

.ovw-tse-hint {
  margin: 0;
  color: #8f95a6;
  font-size: 12.5px;
  line-height: 1.45;
}

.ovw-tse-times {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ovw-tse-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: rgba(255, 214, 102, 0.1);
  border: 1px solid rgba(255, 214, 102, 0.4);
  color: #ffd666;
  border-radius: 999px;
  padding: 4px 6px 4px 11px;
  font-size: 13px;
  font-weight: 600;
}

.ovw-tse-chip button {
  background: none;
  border: none;
  color: #b7a067;
  cursor: pointer;
  font-size: 11px;
  min-width: 22px;
  min-height: 22px;
}

.ovw-tse-none {
  color: #6e7382;
  font-size: 12.5px;
}

.ovw-tse-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ovw-tse-input {
  background: #242731;
  border: 1px solid #333748;
  border-radius: 9px;
  color: #e8eaf2;
  padding: 6px 9px;
  font-size: 14px;
  min-height: 34px;
  color-scheme: dark;
}

.ovw-tse-scopes {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ovw-tse-scope {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  color: #cfd3e0;
  min-height: 32px;
  cursor: pointer;
}

.ovw-tse-reset {
  margin-left: auto;
  background: none;
  border: 1px solid #3a3f4f;
  border-radius: 7px;
  color: #8f95a6;
  font-size: 11.5px;
  padding: 3px 8px;
  cursor: pointer;
}

.ovw-tse-reset:hover {
  border-color: #e5484d;
  color: #ff8a8d;
}

.ovw-tse-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.ovw-tool.primary {
  background: linear-gradient(135deg, #1767fd, #6e4aff);
  border: none;
  color: #fff;
}

.ovw-slot {
  height: 44px;
  border: 1px dashed rgba(224, 123, 57, 0.7);
  background: rgba(224, 123, 57, 0.08);
  border-radius: 12px;
}

/* --- Карточка --- */

/* Шапка проекта ложится на край карточки, поверх её отступов. */
.ovw-card > .ovw-band {
  margin: -12px -13px 0 -16px;
}

.ovw-sub > .ovw-band {
  margin: -10px -12px 0 -16px;
}

.ovw-card {
  position: relative;
  background: linear-gradient(160deg, #1e2129, #1a1c23);
  border: 1px solid #262a36;
  border-radius: 14px;
  padding: 12px 13px 11px 16px;
  cursor: grab;
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow: hidden;
  /* touch-action не трогаем: колонки на телефоне листаются свайпом прямо по
     карточкам, а драг начинается с удержания и сам гасит прокрутку. */
  transition: border-color 0.16s, transform 0.16s, box-shadow 0.16s, opacity 0.2s;
}

.ovw-card::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--accent);
}

.ovw-card:hover {
  border-color: var(--accent);
  transform: translateY(-2px);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.35);
}

.ovw-card:active {
  cursor: grabbing;
}

.ovw-card.muted {
  opacity: 0.55;
}

.ovw-card.ghosted {
  opacity: 0.25;
  transform: none;
}

/* Карточку закрыли — она коротко «выдыхает» и зеленеет. Ради этого момента
   всё и делается. */
.ovw-card.pop {
  animation: pop 0.62s cubic-bezier(0.2, 1.4, 0.4, 1);
  border-color: #63c94f;
  box-shadow: 0 0 24px rgba(99, 201, 79, 0.35);
}

@keyframes pop {
  0% {
    transform: scale(1);
  }
  35% {
    transform: scale(1.05);
  }
  100% {
    transform: scale(1);
  }
}

.ovw-card.live {
  border-color: rgba(255, 214, 102, 0.6);
  box-shadow: 0 0 0 1px rgba(255, 214, 102, 0.15);
}

.ovw-card.late {
  border-color: rgba(229, 72, 77, 0.45);
}

.ovw-card-top {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}

.ovw-check {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  margin-top: 1px;
  border-radius: 50%;
  border: 2px solid #4d5262;
  background: transparent;
  color: #101219;
  font-size: 12px;
  font-weight: 800;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.14s, background 0.14s, border-color 0.14s, box-shadow 0.14s;
}

.ovw-check:hover {
  border-color: #63c94f;
  transform: scale(1.16);
  box-shadow: 0 0 12px rgba(99, 201, 79, 0.4);
}

.ovw-check.on {
  background: #63c94f;
  border-color: #63c94f;
}

.ovw-card-title {
  color: #f0f2f7;
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
  flex: 1;
}

.ovw-card.muted .ovw-card-title {
  text-decoration: line-through;
  color: #9aa0b1;
}

.ovw-card-emoji {
  margin-right: 6px;
}

.ovw-card-prio {
  color: #e5484d;
  font-weight: 700;
  font-size: 12px;
  flex-shrink: 0;
}

/* Признак ссылки в Jira — тот же синий кружок, что на кнопке в карточке. */
.ovw-jira {
  flex-shrink: 0;
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #2684ff;
  color: #fff;
  font-size: 10.5px;
  font-weight: 800;
  line-height: 1;
}

/* «С ИИ / руками»: две половинки одной таблетки. Пока ничего не выбрано —
   обе приглушены; выбранная горит, вторая остаётся видна, чтобы переключить. */
.ovw-mode {
  display: inline-flex;
  flex-shrink: 0;
  border: 1px solid #2f3340;
  border-radius: 14px;
  overflow: hidden;
}

.ovw-mode button {
  background: transparent;
  border: none;
  min-width: 28px;
  height: 26px;
  padding: 0 4px;
  font-size: 13px;
  cursor: pointer;
  opacity: 0.35;
  filter: grayscale(1);
  transition: opacity 0.15s, filter 0.15s, background 0.15s;
}

.ovw-mode button:hover {
  opacity: 0.8;
  filter: none;
}

.ovw-mode button.on {
  opacity: 1;
  filter: none;
}

.ovw-mode button.ai.on {
  background: #2a2140;
}

.ovw-mode button.manual.on {
  background: #1b2b1d;
}

.ovw-mode.set {
  border-color: #454a5a;
}

/* --- Время на карточке --- */

.ovw-when {
  display: flex;
  flex-direction: column;
  gap: 5px;
  background: #15161c;
  border: 1px solid #24262f;
  border-radius: 10px;
  padding: 6px 9px 7px;
}

.ovw-when.live {
  background: rgba(255, 214, 102, 0.08);
  border-color: rgba(255, 214, 102, 0.35);
}

.ovw-when.soon {
  border-color: rgba(224, 123, 57, 0.4);
}

.ovw-when.late {
  background: rgba(229, 72, 77, 0.07);
  border-color: rgba(229, 72, 77, 0.32);
}

.ovw-when-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}

.ovw-when-time {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 16px;
  font-weight: 700;
  color: #f0f2f7;
  letter-spacing: 0.02em;
  line-height: 1;
}

.ovw-when-time.end {
  font-size: 13.5px;
  font-weight: 600;
  color: #9aa0b1;
}

.ovw-when-dash {
  color: #5b6070;
  font-size: 11px;
}

.ovw-when-dur {
  color: #7a7f8e;
  font-size: 11px;
}

.ovw-when-rel {
  margin-left: auto;
  font-size: 11px;
  color: #8f95a6;
  white-space: nowrap;
}

.ovw-when.live .ovw-when-rel {
  color: #ffd666;
  font-weight: 600;
}

.ovw-when.soon .ovw-when-rel {
  color: #e8b04b;
}

.ovw-when.late .ovw-when-rel {
  color: #ff9ba0;
}

/* Полоска суток с 6:00 до полуночи: карточка сразу показывает, куда она
   попадает в дне, а не только «во сколько». */
.ovw-track {
  position: relative;
  height: 4px;
  background: #22242d;
  border-radius: 3px;
  overflow: hidden;
}

.ovw-track-seg {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 3px;
  background: linear-gradient(90deg, var(--accent), #e8b04b);
}

.ovw-when.live .ovw-track-seg {
  background: linear-gradient(90deg, #ffd666, #ff9d3d);
}

.ovw-track-now {
  position: absolute;
  top: -2px;
  bottom: -2px;
  width: 2px;
  background: #fff;
  box-shadow: 0 0 6px rgba(255, 255, 255, 0.8);
}

/* --- Остальное на карточке --- */

.ovw-card-tags {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.ovw-tag {
  border: 1px solid;
  border-radius: 20px;
  padding: 1px 8px;
  font-size: 10.5px;
}

.ovw-card-excerpt {
  margin: 0;
  color: #9aa0b1;
  font-size: 12.5px;
  line-height: 1.6;
}

.ovw-card-checks {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ovw-card-bar {
  flex: 1;
  height: 4px;
  background: #22242d;
  border-radius: 3px;
  overflow: hidden;
}

.ovw-card-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, #1767fd, #63c94f);
  transition: width 0.3s;
}

.ovw-card-bar-label {
  color: #7a7f8e;
  font-size: 11px;
}

.ovw-card-blocked {
  background: rgba(229, 72, 77, 0.14);
  border-left: 2px solid #e5484d;
  border-radius: 5px;
  padding: 4px 8px;
  color: #ffc9cb;
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* «Висит с прошлого дня»: та же плашка, что у блокера, но своим накалом —
   сутки предупреждают, от четырёх дней это уже красный флаг. */
.ovw-card-stale {
  border-radius: 5px;
  padding: 4px 8px;
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ovw-card-stale.warn {
  background: rgba(224, 123, 57, 0.12);
  border-left: 2px solid #e07b39;
  color: #f4c79b;
}

.ovw-card-stale.hot {
  background: rgba(224, 123, 57, 0.2);
  border-left: 2px solid #f0932b;
  color: #ffd6a8;
  font-weight: 600;
}

.ovw-card-stale.bad {
  background: rgba(229, 72, 77, 0.18);
  border-left: 2px solid #e5484d;
  color: #ffc9cb;
  font-weight: 600;
}

.ovw-alert.stale {
  background: linear-gradient(90deg, rgba(224, 123, 57, 0.18), transparent 70%);
  border-color: #6b4526;
  border-left-color: #e07b39;
  color: #f4c79b;
}

.ovw-alert.stale.bad {
  background: linear-gradient(90deg, rgba(229, 72, 77, 0.18), transparent 70%);
  border-color: #6b2b2e;
  border-left-color: #e5484d;
  color: #ffc9cb;
}

.ovw-alert-dim {
  opacity: 0.8;
}

.ovw-card-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.ovw-chip {
  font-size: 10.5px;
  color: #8f95a6;
  background: #16171d;
  border: 1px solid #262a36;
  border-radius: 20px;
  padding: 1px 8px;
}

.ovw-chip.due {
  color: #cfd3e0;
}

.ovw-chip.bad {
  color: #ff9ba0;
  border-color: #6b2b2e;
  background: rgba(229, 72, 77, 0.12);
}

.ovw-card-carry {
  background: none;
  border: none;
  color: #4a4f5c;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 2px 4px;
  flex-shrink: 0;
}

.ovw-card-carry:hover:not(:disabled) {
  color: #e0b070;
}

.ovw-card-carry.on {
  color: #e07b39;
}

.ovw-card-carry:disabled {
  opacity: 0.5;
}

.ovw-chip.span {
  color: #9ec5ff;
  border-color: rgba(74, 168, 255, 0.35);
}

.ovw-chip.carry {
  color: #e0b070;
  border-color: rgba(224, 123, 57, 0.4);
}

/* --- Горящий срок --- */

/* Последний час до дедлайна и просрочка: карточку должно быть видно с другого
   конца доски, поэтому греется рамка целиком, а не один чип. */
.ovw-card.due-soon,
.ovw-sub.due-soon {
  border-color: rgba(255, 214, 102, 0.75);
  border-style: solid;
  animation: due-pulse 2.4s ease-in-out infinite;
}

.ovw-card.due-over,
.ovw-sub.due-over {
  border-color: rgba(229, 72, 77, 0.8);
  border-style: solid;
  box-shadow: 0 0 0 1px rgba(229, 72, 77, 0.25), 0 0 22px rgba(229, 72, 77, 0.22);
}

.ovw-card.muted.due-over,
.ovw-sub.muted.due-over {
  box-shadow: none;
}

@keyframes due-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 1px rgba(255, 214, 102, 0.18), 0 0 14px rgba(255, 214, 102, 0.14);
  }
  50% {
    box-shadow: 0 0 0 1px rgba(255, 214, 102, 0.4), 0 0 26px rgba(255, 214, 102, 0.34);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ovw-card.due-soon,
  .ovw-sub.due-soon {
    animation: none;
    box-shadow: 0 0 0 1px rgba(255, 214, 102, 0.35);
  }
}

.ovw-chip.due.soon {
  color: #ffd666;
  border-color: rgba(255, 214, 102, 0.45);
  background: rgba(255, 214, 102, 0.1);
}

.ovw-sub-flag.dupe {
  border-color: #e07b3966;
  color: #e07b39;
}

.ovw-card-collapsed {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  padding: 4px 8px;
  border-radius: 8px;
  background: #e07b3914;
  border: 1px solid #e07b3933;
  font-size: 11px;
  color: #c7cbd6;
}

.ovw-card-collapsed-text {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ovw-card-collapsed-btn {
  flex: none;
  border: none;
  background: transparent;
  color: #8a90a0;
  font-size: 11px;
  cursor: pointer;
  padding: 0;
}

.ovw-card-collapsed-btn:hover {
  color: #e07b39;
}

.ovw-sub-flag.due.soon {
  color: #ffd666;
  border-color: rgba(255, 214, 102, 0.45);
  background: rgba(255, 214, 102, 0.1);
}

.ovw-sub-flag.due.bad {
  color: #ff9ba0;
  border-color: rgba(229, 72, 77, 0.5);
  background: rgba(229, 72, 77, 0.12);
}

/* Срок не сегодня: плашка спокойная — это не крик, а напоминание, что дело уже
   на подходе. */
.ovw-sub-flag.due.later {
  color: #8fb8d8;
  border-color: rgba(74, 168, 255, 0.35);
  background: rgba(74, 168, 255, 0.1);
}

/* --- Подзадача с главной страницы --- */

/* Стоит в колонке своего статуса вперемешку с карточками дня; рамка — цвета
   своего проекта. */
.ovw-sub {
  position: relative;
  cursor: grab;
  background: linear-gradient(160deg, #1e2129, #1a1c23);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, #262a36);
  border-radius: 14px;
  padding: 10px 12px 10px 16px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  overflow: hidden;
  transition: border-color 0.16s, opacity 0.2s;
}

.ovw-sub::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--accent);
}

.ovw-sub:hover {
  border-color: var(--accent);
}

.ovw-sub:active {
  cursor: grabbing;
}

.ovw-sub.muted {
  opacity: 0.5;
}

.ovw-sub.ghosted {
  opacity: 0.25;
}

/* Дело со сроком на ближайшие дни стоит в дне, но не спорит за внимание с тем,
   что горит сегодня. Под курсором — в полную силу: читать его всё равно надо. */
.ovw-sub.future:not(.muted) {
  opacity: 0.72;
}

.ovw-sub.future:not(.muted):hover {
  opacity: 1;
}

.ovw-sub.pop {
  animation: pop 0.62s cubic-bezier(0.2, 1.4, 0.4, 1);
  border-color: #63c94f;
  box-shadow: 0 0 24px rgba(99, 201, 79, 0.35);
}

.ovw-sub-flag {
  font-size: 10px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #e8b04b;
  background: rgba(224, 123, 57, 0.16);
  border: 1px solid rgba(224, 123, 57, 0.4);
  border-radius: 20px;
  padding: 1px 8px;
}

.ovw-sub-flag.due {
  color: #cfd3e0;
  background: #16171d;
  border-color: #262a36;
  text-transform: none;
  letter-spacing: 0;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.ovw-sub-top {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}

.ovw-sub-title {
  flex: 1;
  color: #f0f2f7;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.ovw-sub.muted .ovw-sub-title {
  text-decoration: line-through;
  color: #9aa0b1;
}

.ovw-sub-move {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  border: 1px dashed #3f4457;
  background: transparent;
  color: #8f95a6;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.ovw-sub-move:hover {
  border-color: #e07b39;
  border-style: solid;
  color: #e8b04b;
}

.ovw-sub-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  padding-left: 31px;
}

/* Кнопки — в нижней строке, справа: рядом с названием они отбирали у него
   половину ширины. */
.ovw-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.ovw-sub-status {
  font-size: 10.5px;
  border: 1px solid #3f4457;
  border-radius: 20px;
  padding: 1px 8px;
}

.ovw-sub-blockers {
  font-size: 10.5px;
  color: #ffc9cb;
  background: rgba(229, 72, 77, 0.14);
  border: 1px solid rgba(229, 72, 77, 0.4);
  border-radius: 20px;
  padding: 1px 8px;
}

/* --- Призрак под курсором --- */

.ovw-ghost {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 3000;
  pointer-events: none;
  background: #21242e;
  border: 1px solid var(--accent);
  border-left: 3px solid var(--accent);
  border-radius: 12px;
  padding: 10px 12px;
  color: #f0f2f7;
  font-size: 13.5px;
  font-weight: 600;
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.96;
}

/* На узком экране колонки листаются свайпом с прилипанием */
@media (max-width: 760px) {
  .ovw-boards {
    flex-direction: column;
    gap: 12px;
  }
  .ovw-board {
    grid-auto-columns: 86vw;
    scroll-snap-type: x mandatory;
    gap: 10px;
    width: 100%;
  }
  .ovw-col {
    scroll-snap-align: start;
  }
  /* На телефоне «Завтра» уходит под ленту статусов во всю ширину: узкая
     колонка сбоку там просто не поместилась бы, а бросать в неё пальцем
     нужно ещё чаще, чем мышью. */
  .ovw-side {
    width: 100%;
  }
  .ovw-day {
    padding: 13px 15px;
  }
  .ovw-bar-actions {
    margin-left: 0;
    width: 100%;
  }
  .ovw-tool {
    flex: 1;
  }
}
</style>
