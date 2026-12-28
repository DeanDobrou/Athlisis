import { EyeOff, Pencil, Plus, Send, Split } from "lucide-react";
import Link from "next/link";

import { deleteWod, publishWod } from "@/app/actions/wods";
import { ActionButton } from "@/components/action-button";
import { DeleteButton } from "@/components/delete-button";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { WeekNav } from "@/components/week-nav";
import { type ClassSession, listSessionsForWeek } from "@/lib/class-sessions";
import {
  addDays,
  formatDate,
  isRealDate,
  scheduleWeekStart,
  todayInGym,
  TRAINING_DAYS,
  weekdayName,
  weekStart,
} from "@/lib/gym-time";
import { requireAdmin } from "@/lib/session";
import { cn } from "@/lib/utils";
import { timeCap, wodBody, wodName } from "@/lib/wod-text";
import { listSpareWods, type Wod } from "@/lib/wods";

/** A day's WODs in the order of their first class, each with the classes that do it. */
function wodsOf(classes: ClassSession[]) {
  const byId = new Map<string, { wod: Wod; classes: ClassSession[] }>();
  for (const c of classes) {
    if (!c.wod) continue;
    const group = byId.get(c.wod.id) ?? { wod: c.wod, classes: [] };
    group.classes.push(c);
    byId.set(c.wod.id, group);
  }
  return [...byId.values()];
}

const typeNames = (c: ClassSession) => c.types.map((t) => t.name).join(" + ");

function WodBlock({
  wod,
  week,
  spare = false,
  children,
}: {
  wod: Wod;
  week: string;
  /** No class does it, so it can be deleted from here. */
  spare?: boolean;
  children?: React.ReactNode;
}) {
  const name = wodName(wod);
  const body = wodBody(wod);
  return (
    <li className="rounded-md border p-2">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-medium break-words">{name}</p>
        <div className="flex shrink-0 items-start gap-1">
          <ActionButton
            action={publishWod.bind(null, wod.id, !wod.published)}
            variant="ghost"
            size="icon-sm"
            icon={wod.published ? <EyeOff /> : <Send />}
            aria-label={`${wod.published ? "Απόσυρση" : "Δημοσίευση"}, ${name}`}
            title={wod.published ? "Απόσυρση σε πρόχειρο" : "Δημοσίευση στα μέλη"}
          />
          <Link
            href={`/wods/${wod.id}/update?week=${week}`}
            className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
            aria-label={`Επεξεργασία, ${name}`}
            title="Επεξεργασία"
          >
            <Pencil />
          </Link>
          {spare && (
            <DeleteButton
              action={deleteWod.bind(null, wod.id, week)}
              label="του WOD"
              iconOnly
            />
          )}
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        {!wod.published && <Badge variant="outline">Πρόχειρο</Badge>}
        {wod.time_cap_seconds && (
          <Badge variant="secondary">
            Time cap {timeCap(wod.time_cap_seconds)}
          </Badge>
        )}
      </div>
      {body && (
        <p className="text-muted-foreground mt-2 line-clamp-8 text-xs break-words whitespace-pre-line">
          {body}
        </p>
      )}
      {children}
    </li>
  );
}

export default async function WodsPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  await requireAdmin();

  const { week } = await searchParams;
  const today = todayInGym();
  const monday =
    week && isRealDate(week) ? weekStart(week) : scheduleWeekStart(today);

  const [classes, spare] = await Promise.all([
    listSessionsForWeek(monday),
    listSpareWods(),
  ]);
  const days = Array.from({ length: TRAINING_DAYS }, (_, i) =>
    addDays(monday, i),
  );
  const doing = (wod: Wod) => classes.filter((c) => c.wod?.id === wod.id).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">WODs</h1>
        <div className="flex flex-wrap items-start gap-2">
          <WeekNav monday={monday} basePath="/wods" />
          <Link href={`/wods/create?week=${monday}`} className={buttonVariants()}>
            Νέο WOD
          </Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {days.map((day) => {
          const dayed = classes.filter((c) => c.day === day);
          const without = dayed.filter(
            (c) => !c.wod && c.status !== "cancelled",
          );
          return (
            <Card
              key={day}
              size="sm"
              className={cn(
                day === today && "ring-2 ring-primary",
                dayed.length === 0 && "bg-muted/40",
              )}
            >
              <CardHeader>
                <CardTitle>
                  {weekdayName(day)} - {formatDate(day)}
                </CardTitle>
                {day === today && (
                  <CardAction className="text-primary text-xs font-medium">
                    Σήμερα
                  </CardAction>
                )}
              </CardHeader>

              <CardContent className="space-y-3">
                {dayed.length === 0 && (
                  <p className="text-muted-foreground text-xs font-medium">
                    Χωρίς μαθήματα
                  </p>
                )}
                <ul className="space-y-2 empty:hidden">
                  {wodsOf(dayed).map(({ wod, classes: group }) => (
                    <WodBlock key={wod.id} wod={wod} week={monday}>
                      <ul className="mt-2 space-y-1 border-t pt-2">
                        {group.map((c) => (
                          <li
                            key={c.id}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <span
                              className={cn(
                                "min-w-0",
                                c.status === "cancelled" &&
                                  "text-muted-foreground line-through",
                              )}
                            >
                              <span className="font-medium">
                                {c.start_time} - {c.end_time}
                              </span>{" "}
                              {typeNames(c)}
                            </span>
                            {doing(wod) > 1 && (
                              <Link
                                href={`/wods/create?session=${c.id}`}
                                className={buttonVariants({
                                  variant: "ghost",
                                  size: "icon-sm",
                                })}
                                aria-label={`Αλλαγή μόνο για το μάθημα ${c.start_time} στις ${formatDate(day)}`}
                                title="Αλλαγή μόνο για αυτό το μάθημα"
                              >
                                <Split />
                              </Link>
                            )}
                          </li>
                        ))}
                      </ul>
                    </WodBlock>
                  ))}
                </ul>
                {without.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-muted-foreground text-xs font-medium">
                      Χωρίς WOD
                    </p>
                    <ul className="space-y-1">
                      {without.map((c) => (
                        <li key={c.id} className="text-xs">
                          <Link
                            href={`/wods/create?session=${c.id}`}
                            className="hover:underline"
                          >
                            <span className="font-medium">
                              {c.start_time} - {c.end_time}
                            </span>{" "}
                            {typeNames(c)}
                          </Link>
                        </li>
                      ))}
                    </ul>
                    <Link
                      href={`/wods/create?day=${day}`}
                      className="text-muted-foreground hover:text-foreground flex items-center gap-1 pt-1 text-xs"
                    >
                      <Plus className="size-3" />
                      {without.length > 1 ? "WOD για όλα αυτά" : "Προσθήκη WOD"}
                    </Link>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {spare.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Χωρίς μάθημα</h2>
          <p className="text-muted-foreground text-sm">
            Δεν τα κάνει κανένα μάθημα. Με την επεξεργασία τα βάζεις σε
            μαθήματα αυτής της εβδομάδας.
          </p>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {spare.map((wod) => (
              <WodBlock key={wod.id} wod={wod} week={monday} spare />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
