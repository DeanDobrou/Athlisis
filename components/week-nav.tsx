import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { type WeekPath, WeekPicker } from "@/components/week-picker";
import {
  addDays,
  scheduleWeekStart,
  todayInGym,
  TRAINING_DAYS,
} from "@/lib/gym-time";

/** The week controls of every page that shows one week: back, jump, forward, current. */
export function WeekNav({
  monday,
  basePath,
}: {
  monday: string;
  basePath: WeekPath;
}) {
  return (
    <>
      <Link
        href={`${basePath}?week=${addDays(monday, -7)}`}
        className={buttonVariants({ variant: "outline", size: "icon" })}
        aria-label="Προηγούμενη εβδομάδα"
        title="Προηγούμενη εβδομάδα"
      >
        <ChevronLeft />
      </Link>
      <WeekPicker
        monday={monday}
        lastDay={addDays(monday, TRAINING_DAYS - 1)}
        basePath={basePath}
      />
      <Link
        href={`${basePath}?week=${addDays(monday, 7)}`}
        className={buttonVariants({ variant: "outline", size: "icon" })}
        aria-label="Επόμενη εβδομάδα"
        title="Επόμενη εβδομάδα"
      >
        <ChevronRight />
      </Link>
      <Link
        href={`${basePath}?week=${scheduleWeekStart(todayInGym())}`}
        className={buttonVariants({ variant: "outline" })}
      >
        Τρέχουσα εβδομάδα
      </Link>
    </>
  );
}
