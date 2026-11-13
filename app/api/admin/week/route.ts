import { requireAdminApi } from "@/lib/api";
import { listSessionsForWeek, listWeekBookings } from "@/lib/class-sessions";
import {
  isRealDate,
  scheduleWeekStart,
  todayInGym,
  weekStart,
} from "@/lib/gym-time";

/** The week of `start` (the schedule's current week without one), each class with who is booked on it. */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const raw = new URL(request.url).searchParams.get("start") ?? "";
  const start = isRealDate(raw)
    ? weekStart(raw)
    : scheduleWeekStart(todayInGym());
  const [classes, bookings] = await Promise.all([
    listSessionsForWeek(start),
    listWeekBookings(start),
  ]);

  return Response.json(
    {
      start,
      classes: classes.map((c) => ({
        ...c,
        people: bookings.filter((b) => b.session_id === c.id),
      })),
    },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}
