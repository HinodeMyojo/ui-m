// Ритм месяца: что по плану в каждый день. Рабочая неделя — с воскресенья
// по пятницу, суббота — отдых. 1-го ставятся цели и план по неделям, по
// воскресеньям план правится, по пятницам самотест, в последнюю пятницу —
// итоговый опросник, в последний день — саммари.

export const RHYTHM = {
  goal: {
    title: "Цели и план",
    color: "#ff8a5c",
    text: "Ставлю цели и выбираю навыки, из них складываются ежедневные занятия. На каждую неделю записываю, что к её концу знаю и могу рассказать. Вопросы к самотестам составляю с ИИ. Указываю прогноз успеха и неопределённость в процентах.",
  },
  fix: {
    title: "Корректировка",
    color: "#6fb3ff",
    text: "Разбираю прошлую неделю и её блокеры, переношу занятия на свободные дни этой недели.",
  },
  study: {
    title: "Погружение",
    color: "#c4c1bb",
    text: "Выясняю вопросы недели, разбираюсь в контексте. В конце дня записываю блокеры.",
  },
  test: {
    title: "Самотест ≥ 90%",
    color: "#5fd4b0",
    text: "2–3 часа отвечаю на вопросы недели. Меньше 90% верных — ещё несколько часов на незнакомые темы и пересдача.",
  },
  quiz: {
    title: "Итоговый опросник",
    color: "#d2b0ff",
    text: "Только основные вопросы месяца, для закрепления.",
  },
  sum: {
    title: "Саммари",
    color: "#f2efe8",
    text: "Что узнал, как прошли самотесты, насколько сбылся прогноз.",
  },
  rest: {
    title: "Отдых",
    color: "#8b8e98",
    text: "Выходной.",
  },
};

const SUNDAY = 0;
const FRIDAY = 5;
const SATURDAY = 6;

function monthOf(date) {
  const y = date.getFullYear();
  const m = date.getMonth();
  const days = new Date(y, m + 1, 0).getDate();
  const offset = new Date(y, m, 1).getDay();
  let lastFriday = days;
  while (new Date(y, m, lastFriday).getDay() !== FRIDAY) lastFriday--;
  // Первая неделя из трёх дней и меньше сливается со следующей:
  // проверять и править после неё ещё нечего.
  const short = offset >= 4;
  return { days, offset, lastFriday, short };
}

export function rhythmOf(date) {
  const d = date.getDate();
  const wd = date.getDay();
  const { days, offset, lastFriday, short } = monthOf(date);
  const early = short && d <= 8 - offset;
  const keys = [];
  if (d === 1) keys.push("goal");
  if (wd === SUNDAY && d > 1 && d < days && !early) keys.push("fix");
  if (wd === FRIDAY && !early) keys.push("test");
  if (d === lastFriday) keys.push("quiz");
  if (d === days) keys.push("sum");
  if (wd === SATURDAY) keys.push("rest");
  return keys;
}

// Полный план дня: в будни без особых дел — погружение.
export function planOf(date) {
  const keys = rhythmOf(date);
  const busy = keys.some((k) => k === "test" || k === "quiz" || k === "rest");
  return busy ? keys : [...keys, "study"];
}

export function planWeek(date) {
  const { offset, short } = monthOf(date);
  return Math.max(1, Math.floor((offset + date.getDate() - 1) / 7) + 1 - (short ? 1 : 0));
}

export function rhythmDates(year, month) {
  const out = { fix: [], test: [], quiz: [], sum: [] };
  const days = new Date(year, month + 1, 0).getDate();
  for (let d = 1; d <= days; d++) {
    for (const key of rhythmOf(new Date(year, month, d))) out[key]?.push(d);
  }
  return out;
}
