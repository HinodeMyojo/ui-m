import { setTaskLogStatus, updateTaskAPI } from "@/components/api.js";
import { siteInstant, siteYmd } from "@/utils/siteTime.js";

const END_OF_DAY = 23 * 60;

// Вернуть отложенную подзадачу в план дня date. В дне она стоит своим сроком,
// поэтому прошедший срок двигаем на этот день с тем же временем, а
// отсутствующий ставим на вечер.
export async function unshelveSub(sub, date, taskStatuses) {
  const deadlineDay = sub.deadline ? siteYmd(sub.deadline) : "";
  if (deadlineDay < date) {
    const days = deadlineDay ? (Date.parse(date) - Date.parse(deadlineDay)) / 86400000 : 0;
    const end = deadlineDay
      ? new Date(Date.parse(sub.deadline) + days * 86400000)
      : siteInstant(date, END_OF_DAY);
    await updateTaskAPI(sub.id, {
      title: sub.title,
      start: sub.start || null,
      end: end.toISOString(),
      color: sub.color || "",
    });
  }
  const todo = taskStatuses.find((st) => st.column === "todo");
  await setTaskLogStatus({ taskId: sub.id, statusId: todo?.id || null, entryDate: date });
}
