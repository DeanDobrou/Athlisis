import "server-only";

import type { PoolClient } from "pg";

/**
 * The SQL every lib file shares: which bookings hold a place, which
 * membership pays, what covers a date, what is owed, and the member lock.
 * It imports nothing from lib, so any file can use it.
 */

export const HOLDS_A_PLACE = "('booked', 'checked_in', 'no_show')";

/** Which of several memberships a booking takes: unlimited first, then the one ending soonest. */
export const PAYING_ORDER =
  "m.visits_remaining IS NULL DESC, m.ends_on ASC NULLS LAST, m.id";

/** The member lock for whoever a row belongs to; only the member row is locked. */
export async function lockMemberOf(
  client: PoolClient,
  table: "bookings" | "memberships",
  id: number,
): Promise<string | null> {
  const { rows } = await client.query<{ user_id: string }>(
    `SELECT r.user_id FROM ${table} r JOIN users u ON u.id = r.user_id
     WHERE r.id = $1 FOR UPDATE OF u`,
    [id],
  );
  return rows[0]?.user_id ?? null;
}

/**
 * The one definition of "this membership covers this date". All three columns
 * matter: an inactive row is not coverage, a row that has not begun is not
 * coverage, and a row that has run out is not coverage. A NULL ends_on is an
 * open-ended period, so it never completes.
 *
 * membershipState() below turns the same columns plus paid_on into the badge
 * staff read. It answers a different question and must never be used as a
 * substitute for this one - see the note there.
 *
 * paid_on is deliberately not read here. An unpaid period is still coverage:
 * the member may train on the promise to pay. What they may not do is make a
 * second promise, and that is a separate rule in the booking service, not a
 * question about whether today is covered.
 *
 * `param` is a placeholder or SQL date expression supplied by the caller,
 * never user input.
 */
export function coversDate(param: string, alias = "m"): string {
  return `(${alias}.status = 'active'
    AND ${alias}.starts_on <= ${param}
    AND (${alias}.ends_on IS NULL OR ${alias}.ends_on >= ${param}))`;
}

/** coversDate() with a visit left: a membership the member can train on that date, paid or not. */
export function coversWithVisit(param: string, alias = "m"): string {
  return `(${coversDate(param, alias)}
    AND (${alias}.visits_remaining IS NULL OR ${alias}.visits_remaining > 0))`;
}

/** Whether a membership is money the member still owes: active and not paid. */
export function owes(alias = "m"): string {
  return `(${alias}.status = 'active' AND ${alias}.paid_on IS NULL)`;
}

/**
 * The display state, derived from the same columns as coversDate() plus
 * paid_on. The order matters: a status an admin set to inactive wins over
 * everything, then money: owed, or due on a later paid_on (a member allowed to
 * pay at the end of the period), before the dates. A paid membership that has
 * not begun reads as upcoming rather than completed.
 *
 * The relationship to coversDate() runs one way only. 'active' is coversDate()
 * being true *and* the money collected, so coverage implies 'active',
 * 'unpaid' or 'scheduled' - never the reverse. Unpaid and scheduled rows are
 * not tested against the dates, so one whose period ended still reads Unpaid
 * or Scheduled. That is deliberate: money not yet in has to stay visible in
 * the ledger until it arrives.
 *
 * So the badge is not a coverage check. Anything deciding whether a member may
 * train calls coversWithVisit() (or hasCoverageToday()), never this.
 */
export function membershipState(alias = "m"): string {
  return `CASE
    WHEN ${alias}.status <> 'active' THEN 'inactive'
    WHEN ${alias}.paid_on IS NULL THEN 'unpaid'
    WHEN ${alias}.paid_on > current_date THEN 'scheduled'
    WHEN ${alias}.starts_on > current_date THEN 'upcoming'
    WHEN ${finished(alias)} THEN 'completed'
    ELSE 'active'
  END`;
}

/** Whether a membership is over: its period has ended, or it is a pack with no visits left. */
export function finished(alias = "m"): string {
  return `CASE WHEN ${alias}.ends_on IS NOT NULL THEN ${alias}.ends_on < current_date
               ELSE ${alias}.visits_remaining IS NOT DISTINCT FROM 0 END`;
}

/**
 * The one definition of a membership period: 10 March runs to 10 April, the
 * same day of the next month. Postgres clamps the short months, so 31 January
 * ends 28 February rather than overflowing into March.
 *
 * Both ends are inclusive, so a renewal starting on the end date shares that
 * one day with the period before it. findOverlap() allows exactly that much
 * and no more.
 *
 * A one_time plan gets no end date - a visit pack is consumed by count, not by
 * the calendar.
 *
 * `startParam` is a placeholder or SQL date expression supplied by the caller,
 * never user input. The query must join `plans` under `alias`.
 */
export function periodEndsOn(startParam: string, alias = "p"): string {
  return `CASE ${alias}.billing_interval
    WHEN 'monthly' THEN (${startParam}::date + interval '1 month')::date
    WHEN 'yearly'  THEN (${startParam}::date + interval '1 year')::date
    ELSE NULL
  END`;
}
