// Конвейер задач на компьютере пользователя. Обычно он сам каждые 5 секунд
// забирает с сайта дела с 🤖 (режим Б). В режиме А дело с 🤖 ему сразу
// отправляет эта страница — только из браузера на том же компьютере, поэтому
// режим включается здесь, а не в профиле на сервере.

const LOCAL_KEY = "conveyor.local";
const LOCAL_INTAKE = "http://127.0.0.1:5490/intake/tasks";

export function conveyorLocalOn() {
  return localStorage.getItem(LOCAL_KEY) === "1";
}

export function setConveyorLocal(on) {
  if (on) localStorage.setItem(LOCAL_KEY, "1");
  else localStorage.removeItem(LOCAL_KEY);
}

// pick: { ref: "card:<id>" | "task:<id>", title, parent }. Ответ конвейера:
// { taskId, taken, reason } — номер задачи он ищет в названии сам.
export async function sendToConveyor(pick) {
  let response;
  try {
    response = await fetch(LOCAL_INTAKE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pick),
    });
  } catch {
    throw new Error("конвейер на этом компьютере не отвечает: запущен ли он и разрешён ли браузеру доступ к локальной сети?");
  }
  if (!response.ok) {
    throw new Error(`конвейер ответил ${response.status}: в нём включён режим local?`);
  }
  return response.json();
}
