import { notFound } from "next/navigation";

import { deleteWod, updateWod } from "@/app/actions/wods";
import { DeleteButton } from "@/components/delete-button";
import { WodForm } from "@/components/wod-form";
import { listSessionsForWeek } from "@/lib/class-sessions";
import {
  isRealDate,
  scheduleWeekStart,
  todayInGym,
  weekStart,
} from "@/lib/gym-time";
import { requireAdmin } from "@/lib/session";
import { wodName } from "@/lib/wod-text";
import { getWod, wodDays } from "@/lib/wods";

export default async function UpdateWodPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ week?: string }>;
}) {
  await requireAdmin();

  const [{ id }, { week }] = await Promise.all([params, searchParams]);
  const wod = await getWod(id);
  if (!wod) notFound();

  // Without a week in the URL, the last one that does this WOD.
  const days = await wodDays(wod.id);
  const date = week && isRealDate(week) ? week : days.at(-1);
  const monday = date ? weekStart(date) : scheduleWeekStart(todayInGym());
  const elsewhere = days.filter((d) => weekStart(d) !== monday).length;
  const classes = (await listSessionsForWeek(monday)).filter(
    (c) => c.status !== "cancelled" || c.wod?.id === wod.id,
  );

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold break-words">{wodName(wod)}</h1>
          <p className="text-muted-foreground text-sm">
            Η αλλαγή ισχύει για όλα τα μαθήματα που κάνουν αυτό το WOD.
            {elsewhere > 0 &&
              ` Σε άλλες εβδομάδες το κάνουν ακόμη: ${elsewhere}.`}
          </p>
        </div>
        <DeleteButton
          action={deleteWod.bind(null, wod.id, monday)}
          label="του WOD"
        />
      </div>
      <WodForm
        action={updateWod}
        id={wod.id}
        initial={wod}
        week={monday}
        classes={classes}
        ticked={classes.filter((c) => c.wod?.id === wod.id).map((c) => c.id)}
        submitLabel="Αποθήκευση WOD"
      />
    </div>
  );
}
