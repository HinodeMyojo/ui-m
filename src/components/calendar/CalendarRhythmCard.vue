<script setup>
// Карточка над «Сегодня»: что по ритму месяца сегодня и когда остальное.
import { computed } from "vue";
import { parseDay } from "./calendarLayers.js";
import { RHYTHM, planOf, planWeek, rhythmDates } from "./monthRhythm.js";

const props = defineProps({
  today: { type: String, required: true }, // YYYY-MM-DD
  month: { type: Date, required: true }, // любой день месяца на сетке
});

const day = computed(() => parseDay(props.today));
const plan = computed(() => planOf(day.value).map((key) => ({ key, ...RHYTHM[key] })));

const monthName = computed(() => props.month.toLocaleDateString("ru-RU", { month: "long" }));
const dates = computed(() => {
  const d = rhythmDates(props.month.getFullYear(), props.month.getMonth());
  return [
    { key: "goal", label: "цели", days: [1] },
    { key: "fix", label: "корректировки", days: d.fix },
    { key: "test", label: "самотесты", days: d.test },
    { key: "quiz", label: "опросник", days: d.quiz },
    { key: "sum", label: "саммари", days: d.sum },
  ];
});
</script>

<template>
  <section class="rh">
    <p class="rh-week">По плану · неделя {{ planWeek(day) }}</p>
    <div v-for="p in plan" :key="p.key" class="rh-item" :style="{ '--c': p.color }">
      <h3>{{ p.title }}</h3>
      <p>{{ p.text }}</p>
    </div>
    <details class="rh-month">
      <summary>Как устроен {{ monthName }}</summary>
      <ul>
        <li v-for="d in dates" :key="d.key" :style="{ '--c': RHYTHM[d.key].color }">
          <span>{{ d.label }}</span>
          <b>{{ d.days.join(", ") || "—" }}</b>
        </li>
      </ul>
      <p>Рабочая неделя — с воскресенья по пятницу, суббота — отдых. Самотест — 2–3 часа, порог 90%.</p>
    </details>
  </section>
</template>

<style scoped>
.rh {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 14px 16px;
}
.rh-week {
  margin: 0 0 6px;
  color: var(--mute);
  font-size: 14px;
}
.rh-item + .rh-item {
  margin-top: 10px;
}
.rh-item h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 2px;
  font-size: 16px;
  font-weight: 600;
  color: var(--c);
}
.rh-item h3::before {
  content: "";
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--c);
  flex: none;
}
.rh-item p,
.rh-month p {
  margin: 0;
  color: var(--soft);
  font-size: 14px;
  line-height: 1.45;
}
.rh-month {
  margin-top: 12px;
  border-top: 1px solid var(--line);
  padding-top: 10px;
}
.rh-month summary {
  cursor: pointer;
  color: var(--ink);
  font-size: 14px;
}
.rh-month ul {
  list-style: none;
  margin: 8px 0;
  padding: 0;
}
.rh-month li {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 3px 0;
  font-size: 14px;
  color: var(--mute);
}
.rh-month li b {
  font-weight: 500;
  color: var(--c);
}
</style>
