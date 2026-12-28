import { notFound } from "next/navigation";

import { createWod } from "@/app/actions/wods";
import { WodForm } from "@/components/wod-form";
import { getSession, listSessionsForWeek } from "@/lib/class-sessions";
import {
  formatDate,
  isRealDate,
  scheduleWeekStart,
  todayInGym,
  weekdayName,
  weekStart,
} from "@/lib/gym-time";
import { requireAdmin } from "@/lib/session";

/**
 * `?session=` writes a WOD for that class alone, starting from the text of the
 * one it does now, which its other classes keep. `?day=` ticks that day's
 * classes that have none. `?week=` only picks the week to list.
 */
export default async function NewWodPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string; day?: string; week?: string }>;
}) {
  await requireAdmin();

  const { session: rawSession, day, week } = await searchParams;
  const only = rawSession ? await getSession(rawSession) : null;
  if (rawSession && !only) notFound();

  const date = [only?.day, day, week].find((d) => d && isRealDate(d));
  const monday = date ? weekStart(date) : scheduleWeekStart(todayInGym());
  const classes = (await listSessionsForWeek(monday)).filter(
    (c) => c.status !== "cancelled" || c.id === only?.id,
  );
  const ticked = only
    ? [only.id]
    : classes.filter((c) => c.day === day && !c.wod).map((c) => c.id);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Νέο WOD</h1>
        {only && (
          <p className="text-muted-foreground text-sm">
            Μόνο για το μάθημα {only.start_time} - {only.end_time},{" "}
            {weekdayName(only.day)} {formatDate(only.day)}.
            {only.wod &&
              " Ξεκινά από το WOD που έχει τώρα. Τα άλλα μαθήματα δεν αλλάζουν."}
          </p>
        )}
      </div>
      <WodForm
        action={createWod}
        initial={only?.wod ?? undefined}
        week={monday}
        classes={classes}
        ticked={ticked}
        submitLabel="Αποθήκευση WOD"
      />
    </div>
  );
}
