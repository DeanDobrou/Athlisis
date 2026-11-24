import "server-only";

import type { PoolClient } from "pg";

import {
  type ClassSession,
  listSessionsForWeek,
  listWeekBookings,
  type WeekBooking,
} from "@/lib/class-sessions";
import { db, likeLiteral, memberSearch, type Queryable } from "@/lib/db";
import { weekStart } from "@/lib/gym-time";
import { describeOverlap, findOverlap } from "@/lib/memberships";
import { formatMoney } from "@/lib/money";
import {
  coversDate,
  coversWithVisit,
  HOLDS_A_PLACE,
  lockMemberOf,
  owes,
  PAYING_ORDER,
  periodEndsOn,
} from "@/lib/rules";

/**
 * The booking rules, in one place, so the web dashboard today and the mobile
 * API later can only ever book one way. Every write takes a client that is
 * already inside a transaction: actions wrap it in withTransaction, and
 * scripts/check-bookings.mts wraps it in one that is rolled back.
 *
 * Locks are always taken member first, then class. Locking the member
 * serialises everything done to one member at a time - two bookings, a
 * booking and a cancellation, a move, a void - which is what makes the
 * per-member rules (one class a day, the unpaid gate, visit counting) safe
 * without locking more. Taking them in a fixed order is what stops two
 * transactions deadlocking on each other.
 */

/** Members may cancel until this many minutes before a class starts. */
export const MEMBER_CANCEL_CUTOFF_MINUTES = 60;

/** Members may check in from this many minutes before a class starts until it ends. */
export const MEMBER_CHECK_IN_OPENS_MINUTES = 10;

type Refused = { ok: false; error: string };

/** Whether membership `m` can pay for a class on `param`: covers it, paid, a visit left. */
const paysFor = (param: string) =>
  `(${coversWithVisit(param)} AND m.paid_on IS NOT NULL)`;

type LockedSession = {
  ok: true;
  capacity: number;
  day: string;
  started: boolean;
  ended: boolean;
};

/** Locks the class row, since capacity is a count across rows; refuses a cancelled one. */
async function lockSession(
  client: PoolClient,
  sessionId: number,
): Promise<LockedSession | Refused> {
  const { rows } = await client.query<{
    capacity: number;
    status: string;
    day: string;
    started: boolean;
    ended: boolean;
  }>(
    `SELECT capacity, status, to_char(starts_at, 'YYYY-MM-DD') AS day,
            starts_at <= now() AS started, ends_at < now() AS ended
     FROM class_sessions WHERE id = $1 FOR UPDATE`,
    [sessionId],
  );
  if (rows.length === 0) return { ok: false, error: "Άγνωστο μάθημα." };
  if (rows[0].status === "cancelled") {
    return { ok: false, error: "Το μάθημα έχει ακυρωθεί." };
  }
  const { capacity, day, started, ended } = rows[0];
  return { ok: true, capacity, day, started, ended };
}

/**
 * One class a day, for a booking and a move alike, and a full class is refused
 * for a booking. A move, the one caller with `exceptBookingId`, may go over
 * capacity: staff choose to squeeze someone in, and the class then reads 9/8.
 * `exceptBookingId` also keeps the booking being moved out of the day count.
 * The count is a separate statement after the lock on purpose, or it could
 * read a snapshot from before a concurrent booking committed and oversell.
 */
async function placeRefused(
  client: PoolClient,
  userId: number | string,
  sessionId: number,
  session: LockedSession,
  exceptBookingId: number | null,
  forMember = false,
): Promise<Refused | null> {
  const { rowCount: sameDay } = await client.query(
    `SELECT 1 FROM bookings b
     JOIN class_sessions s ON s.id = b.class_session_id
     WHERE b.user_id = $1 AND b.status <> 'cancelled'
       AND s.starts_at::date = $2::date
       AND b.id IS DISTINCT FROM $3::bigint
     LIMIT 1`,
    [userId, session.day, exceptBookingId],
  );
  if (sameDay) {
    return {
      ok: false,
      error: forMember
        ? "Έχεις ήδη κλείσει θέση αυτή την ημέρα."
        : "Το μέλος έχει ήδη κράτηση εκείνη την ημέρα.",
    };
  }

  if (exceptBookingId !== null) return null;
  const { rows: taken } = await client.query<{ count: string }>(
    `SELECT count(*) FROM bookings
     WHERE class_session_id = $1 AND status IN ${HOLDS_A_PLACE}`,
    [sessionId],
  );
  if (Number(taken[0].count) >= session.capacity) {
    return { ok: false, error: "Το μάθημα είναι γεμάτο." };
  }
  return null;
}

export type BookingResult =
  | {
      ok: true;
      bookingId: string;
      membershipId: string;
      createdMembership: boolean;
    }
  | Refused;

/**
 * Books a member into a class. `asMember` is set when members book themselves
 * from the app: they cannot book a class that has started, and refusals are
 * worded for them.
 */
export async function bookMember(
  client: PoolClient,
  userId: number,
  sessionId: number,
  asMember = false,
): Promise<BookingResult> {
  const say = (staff: string, member: string) => (asMember ? member : staff);

  const { rows: member } = await client.query<{ status: string }>(
    "SELECT status FROM users WHERE id = $1 FOR UPDATE",
    [userId],
  );
  if (member.length === 0) return { ok: false, error: "Άγνωστο μέλος." };
  if (member[0].status !== "active") {
    return { ok: false, error: "Το μέλος είναι ανενεργό." };
  }

  const session = await lockSession(client, sessionId);
  if (!session.ok) return session;
  if (asMember && session.started) {
    return { ok: false, error: "Το μάθημα έχει ήδη ξεκινήσει." };
  }
  const { day } = session;

  const { rows: existing } = await client.query<{ status: string }>(
    "SELECT status FROM bookings WHERE user_id = $1 AND class_session_id = $2",
    [userId, sessionId],
  );
  if (existing.length > 0 && existing[0].status !== "cancelled") {
    return {
      ok: false,
      error: say(
        "Το μέλος έχει ήδη κράτηση σε αυτό το μάθημα.",
        "Έχεις ήδη κλείσει θέση σε αυτό το μάθημα.",
      ),
    };
  }

  const { rows: covering } = await client.query<{ id: string }>(
    `SELECT m.id FROM memberships m
     WHERE m.user_id = $1 AND ${paysFor("$2::date")}
     ORDER BY ${PAYING_ORDER} LIMIT 1`,
    [userId, day],
  );

  if (covering.length === 0) {
    const { rowCount: owing } = await client.query(
      `SELECT 1 FROM memberships m
       WHERE m.user_id = $1 AND ${owes()} LIMIT 1`,
      [userId],
    );
    if (owing) {
      return {
        ok: false,
        error: say(
          "Το μέλος χρωστάει για συνδρομή. Νέα κράτηση μόλις πληρώσει.",
          "Εκκρεμεί η πληρωμή της συνδρομής σου. Μόλις τακτοποιηθεί, θα μπορείς να κλείσεις ξανά θέση.",
        ),
      };
    }
  }

  const refused = await placeRefused(
    client,
    userId,
    sessionId,
    session,
    null,
    asMember,
  );
  if (refused) return refused;

  let membershipId: string;
  let createdMembership = false;
  if (covering.length > 0) {
    membershipId = covering[0].id;
  } else {
    const { rows: last } = await client.query<{
      plan_id: string;
      price_cents: number;
    }>(
      `SELECT m.plan_id, p.price_cents
       FROM memberships m JOIN plans p ON p.id = m.plan_id
       WHERE m.user_id = $1
       ORDER BY m.starts_on DESC, m.id DESC LIMIT 1`,
      [userId],
    );
    if (last.length === 0) {
      return {
        ok: false,
        error: say(
          "Το μέλος δεν είχε ποτέ συνδρομή. Η πρώτη γίνεται από την οθόνη Συνδρομές.",
          "Δεν έχεις ακόμη συνδρομή, οπότε δεν μπορείς να κλείσεις θέση.",
        ),
      };
    }

    if (last[0].price_cents === 0) {
      return {
        ok: false,
        error: say(
          "Το μέλος δεν έχει κάλυψη και το τελευταίο του πακέτο είναι δωρεάν, οπότε δεν γίνεται κράτηση με υπόσχεση πληρωμής. Αν συνεχίζει, φτιάξε ξανά τη συνδρομή από την οθόνη Συνδρομές.",
          "Δεν έχεις κάλυψη αυτή την ημέρα, οπότε δεν μπορείς να κλείσεις θέση.",
        ),
      };
    }
    const planId = Number(last[0].plan_id);

    const clash = await findOverlap(client, userId, planId, day);
    if (clash) {
      return {
        ok: false,
        error: say(
          `Το μέλος δεν έχει κάλυψη εκείνη την ημέρα και μια νέα συνδρομή θα επικαλυπτόταν με τη ${describeOverlap(clash)}. Διόρθωσε πρώτα την έναρξή της.`,
          "Δεν έχεις κάλυψη αυτή την ημέρα, και μια νέα συνδρομή θα επικαλυπτόταν με την τρέχουσα.",
        ),
      };
    }

    // Unpaid by construction: paid_on and recorded_by stay NULL, and the plan
    // is priced above zero, which memberships_unpaid_owes_something requires of an unpaid row.
    const { rows: made } = await client.query<{ id: string }>(
      `INSERT INTO memberships
         (user_id, plan_id, starts_on, ends_on, visits_remaining, amount_cents)
       SELECT $1, p.id, $2::date, ${periodEndsOn("$2")}, p.visits, p.price_cents
       FROM plans p WHERE p.id = $3
       RETURNING id`,
      [userId, day, planId],
    );
    membershipId = made[0].id;
    createdMembership = true;
  }

  await client.query(
    `UPDATE memberships SET visits_remaining = visits_remaining - 1
     WHERE id = $1 AND visits_remaining IS NOT NULL`,
    [membershipId],
  );

  const { rows: booking } = await client.query<{ id: string }>(
    `INSERT INTO bookings (user_id, class_session_id, membership_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, class_session_id) DO UPDATE
       SET status = 'booked', membership_id = EXCLUDED.membership_id,
           booked_at = now(), cancelled_at = NULL, checked_in_at = NULL
     RETURNING id`,
    [userId, sessionId, membershipId],
  );

  return {
    ok: true,
    bookingId: booking[0].id,
    membershipId,
    createdMembership,
  };
}

export type CancelResult =
  | { ok: true; membershipId: string; unpaidLeftCents: number | null }
  | Refused;

/**
 * Cancels a booking and returns the visit to `membershipId`, the membership
 * that paid. `unpaidLeftCents` is set when that membership is unpaid with no
 * booking left on it: a promise nobody is keeping, which the caller reports
 * or voids.
 */
export async function cancelBooking(
  client: PoolClient,
  bookingId: number,
): Promise<CancelResult> {
  if ((await lockMemberOf(client, "bookings", bookingId)) === null) {
    return { ok: false, error: "Άγνωστη κράτηση." };
  }

  const { rows: cancelled } = await client.query<{ membership_id: string }>(
    `UPDATE bookings SET status = 'cancelled', cancelled_at = now()
     WHERE id = $1 AND status = 'booked'
     RETURNING membership_id`,
    [bookingId],
  );
  if (cancelled.length === 0) {
    return { ok: false, error: "Η κράτηση δεν είναι ενεργή." };
  }
  const membershipId = cancelled[0].membership_id;

  await client.query(
    `UPDATE memberships SET visits_remaining = visits_remaining + 1
     WHERE id = $1 AND visits_remaining IS NOT NULL`,
    [membershipId],
  );

  const { rows: left } = await client.query<{ amount_cents: number }>(
    `SELECT m.amount_cents FROM memberships m
     WHERE m.id = $1 AND ${owes()}
       AND NOT EXISTS (
         SELECT 1 FROM bookings b
         WHERE b.membership_id = m.id AND b.status <> 'cancelled'
       )`,
    [membershipId],
  );
  return {
    ok: true,
    membershipId,
    unpaidLeftCents: left[0]?.amount_cents ?? null,
  };
}

/**
 * Staff cancel a booking, from the web board or the phone. Refused once its
 * class has ended: with check-in off, a finished class's roster is the record
 * of who came, and cancelling would hand back a visit that was used.
 */
export async function cancelStaffBooking(
  client: PoolClient,
  bookingId: number,
): Promise<CancelResult> {
  const { rows } = await client.query<{ ended: boolean }>(
    `SELECT s.ends_at < now() AS ended
     FROM bookings b
     JOIN class_sessions s ON s.id = b.class_session_id
     WHERE b.id = $1`,
    [bookingId],
  );
  if (rows[0]?.ended) {
    return { ok: false, error: "Ακυρώνεται μόνο κράτηση που δεν έχει γίνει ακόμη." };
  }
  return cancelBooking(client, bookingId);
}

/**
 * cancelBooking(), then voids the membership that paid when it is left unpaid
 * with nothing booked on it. `voided` says whether it went.
 */
async function cancelAndVoid(
  client: PoolClient,
  bookingId: number,
): Promise<(CancelResult & { ok: true; voided: boolean }) | Refused> {
  const r = await cancelBooking(client, bookingId);
  if (!r.ok) return r;
  const voided =
    r.unpaidLeftCents !== null &&
    (await voidUnpaidMembership(client, Number(r.membershipId))).ok;
  return { ...r, unpaidLeftCents: voided ? null : r.unpaidLeftCents, voided };
}

/**
 * A member cancels from the app: only their own booking, and only until
 * MEMBER_CANCEL_CUTOFF_MINUTES before the class. Someone else's booking is
 * reported as unknown. An unpaid membership left with nothing booked is
 * voided, so the member can book again.
 */
export async function cancelOwnBooking(
  client: PoolClient,
  bookingId: number,
  memberId: number,
): Promise<CancelResult> {
  const owner = await lockMemberOf(client, "bookings", bookingId);
  if (owner === null || Number(owner) !== memberId) {
    return { ok: false, error: "Άγνωστη κράτηση." };
  }

  const { rowCount: inTime } = await client.query(
    `SELECT 1 FROM bookings b
     JOIN class_sessions s ON s.id = b.class_session_id
     WHERE b.id = $1
       AND s.starts_at - now() > make_interval(mins => $2::int)`,
    [bookingId, MEMBER_CANCEL_CUTOFF_MINUTES],
  );
  if (!inTime) {
    return {
      ok: false,
      error: `Η ακύρωση γίνεται έως ${MEMBER_CANCEL_CUTOFF_MINUTES} λεπτά πριν από την έναρξη του μαθήματος.`,
    };
  }
  return cancelAndVoid(client, bookingId);
}

export type Candidate = {
  user_id: string;
  member_name: string;
  first_name: string;
  last_name: string;
  status:
    | "ok"
    | "booked"
    | "owes"
    | "same_day"
    | "never"
    | "free"
    | "overlap"
    | "no_coverage";
  /** owes: the oldest membership still owed, to collect before booking. */
  owed?: { id: string; amount_cents: number };
  /** no_coverage: the plan the booking opens, unpaid, at its price. */
  opens?: { id: string; name: string; price_cents: number };
  /** overlap: the period a new membership would overlap. */
  overlap?: string;
};

/**
 * Every active member matching `q`, with what bookMember would do for them on
 * this class, checked in its order. Null for an unknown class.
 *
 * shortcut: reads every match at once, plus one overlap query per member
 * without coverage; page it past a few hundred members.
 */
export async function bookingCandidates(
  sessionId: number,
  q = "",
  runner: Queryable = db(),
): Promise<Candidate[] | null> {
  const { rows: found } = await runner.query<{ day: string }>(
    "SELECT to_char(starts_at, 'YYYY-MM-DD') AS day FROM class_sessions WHERE id = $1",
    [sessionId],
  );
  if (found.length === 0) return null;
  const { day } = found[0];

  const { rows } = await runner.query<{
    user_id: string;
    member_name: string;
    first_name: string;
    last_name: string;
    booked_here: boolean;
    same_day: boolean;
    covered: boolean;
    owed: Candidate["owed"] | null;
    last_plan: Candidate["opens"] | null;
  }>(
    `SELECT u.id AS user_id, u.first_name || ' ' || u.last_name AS member_name,
            u.first_name, u.last_name,
            EXISTS (SELECT 1 FROM bookings b
                    WHERE b.user_id = u.id AND b.class_session_id = $1
                      AND b.status <> 'cancelled') AS booked_here,
            EXISTS (SELECT 1 FROM bookings b
                    JOIN class_sessions s ON s.id = b.class_session_id
                    WHERE b.user_id = u.id AND b.status <> 'cancelled'
                      AND s.starts_at::date = $2::date) AS same_day,
            EXISTS (SELECT 1 FROM memberships m
                    WHERE m.user_id = u.id AND ${paysFor("$2::date")}) AS covered,
            (SELECT json_build_object('id', m.id::text, 'amount_cents', m.amount_cents)
             FROM memberships m WHERE m.user_id = u.id AND ${owes()}
             ORDER BY m.starts_on, m.id LIMIT 1) AS owed,
            (SELECT json_build_object('id', p.id::text, 'name', p.name,
                                      'price_cents', p.price_cents)
             FROM memberships m JOIN plans p ON p.id = m.plan_id
             WHERE m.user_id = u.id
             ORDER BY m.starts_on DESC, m.id DESC LIMIT 1) AS last_plan
     FROM users u
     WHERE u.status = 'active'
       AND ${memberSearch("$3")}
     ORDER BY u.last_name, u.first_name, u.id`,
    [sessionId, day, `%${likeLiteral(q.trim())}%`],
  );

  const decide = async (
    r: (typeof rows)[number],
  ): Promise<Omit<Candidate, "user_id" | "member_name" | "first_name" | "last_name">> => {
    if (r.booked_here) return { status: "booked" };
    if (!r.covered && r.owed) return { status: "owes", owed: r.owed };
    if (r.same_day) return { status: "same_day" };
    if (r.covered) return { status: "ok" };
    if (!r.last_plan) return { status: "never" };
    if (r.last_plan.price_cents === 0) return { status: "free" };
    const clash = await findOverlap(
      runner,
      Number(r.user_id),
      Number(r.last_plan.id),
      day,
    );
    return clash
      ? { status: "overlap", overlap: describeOverlap(clash) }
      : { status: "no_coverage", opens: r.last_plan };
  };

  const candidates: Candidate[] = [];
  for (const r of rows) {
    candidates.push({
      user_id: r.user_id,
      member_name: r.member_name,
      first_name: r.first_name,
      last_name: r.last_name,
      ...(await decide(r)),
    });
  }
  return candidates;
}

/**
 * Check-in and its undo are the same statement with the ends swapped, so they
 * are one function behind the two names below. Neither moves a visit - it was
 * spent at booking - which is what makes a mis-tapped tick safe to take back.
 *
 * The member lock is taken even though one row changes: voidUnpaidMembership
 * holds it while deciding whether the member trained on an unpaid membership,
 * so a check-in cannot land in the middle of a void.
 */
async function setPresence(
  client: PoolClient,
  bookingId: number,
  present: boolean,
): Promise<{ ok: true } | Refused> {
  if ((await lockMemberOf(client, "bookings", bookingId)) === null) {
    return { ok: false, error: "Άγνωστη κράτηση." };
  }

  // The status in the WHERE is the guard: no row means the booking was not in
  // the state this move starts from.
  const { rowCount } = await client.query(
    present
      ? `UPDATE bookings SET status = 'checked_in', checked_in_at = now()
         WHERE id = $1 AND status = 'booked'`
      : `UPDATE bookings SET status = 'booked', checked_in_at = NULL
         WHERE id = $1 AND status = 'checked_in'`,
    [bookingId],
  );
  if (rowCount === 0) {
    return {
      ok: false,
      error: present
        ? "Γίνεται check-in μόνο σε ενεργή κράτηση."
        : "Η κράτηση δεν έχει check-in.",
    };
  }
  return { ok: true };
}

export function checkInBooking(client: PoolClient, bookingId: number) {
  return setPresence(client, bookingId, true);
}

/** Takes a check-in back, for the tap that hit the wrong name. */
export function undoCheckIn(client: PoolClient, bookingId: number) {
  return setPresence(client, bookingId, false);
}

/**
 * Checks a member in from the app: only their own booking, and only from
 * MEMBER_CHECK_IN_OPENS_MINUTES before the class until it ends. Already
 * checked in, by staff or an earlier tap, counts as done.
 */
export async function checkInByMember(
  client: PoolClient,
  bookingId: number,
  memberId: number,
): Promise<{ ok: true } | Refused> {
  const owner = await lockMemberOf(client, "bookings", bookingId);
  if (owner === null || Number(owner) !== memberId) {
    return { ok: false, error: "Άγνωστη κράτηση." };
  }

  const { rows } = await client.query<{ status: string; open: boolean }>(
    `SELECT b.status,
            now() BETWEEN s.starts_at - make_interval(mins => $2::int)
                      AND s.ends_at AS open
     FROM bookings b
     JOIN class_sessions s ON s.id = b.class_session_id
     WHERE b.id = $1`,
    [bookingId, MEMBER_CHECK_IN_OPENS_MINUTES],
  );
  const { status, open } = rows[0];
  if (status === "checked_in") return { ok: true };
  if (status !== "booked") {
    return { ok: false, error: "Η κράτηση δεν είναι ενεργή." };
  }
  if (!open) {
    return {
      ok: false,
      error: `Το check-in γίνεται από ${MEMBER_CHECK_IN_OPENS_MINUTES} λεπτά πριν από την έναρξη έως το τέλος του μαθήματος.`,
    };
  }
  return checkInBooking(client, bookingId);
}

export type CheckInSaveResult = {
  checkedIn: number;
  undone: number;
  refused: string[];
};

/**
 * One class's roll call, saved in one go: every booking on it that is ticked
 * is checked in, every one that is not is returned to a plain booking. The
 * caller sends who is present, not what changed, so the diff is worked out
 * here against what the database actually holds - two admins saving the same
 * class cannot then talk past each other about a booking one of them never
 * saw.
 *
 * Rows are walked in id order so that concurrent saves of the same class take
 * the per-member locks in the same order and cannot deadlock.
 *
 * A booking someone cancelled or moved while the page was open is refused by
 * checkInBooking rather than forced, and its member is named in `refused`. The
 * rest of the save still stands: losing a whole class's ticks because one
 * member left would be worse than reporting the one.
 */
export async function saveSessionCheckIns(
  client: PoolClient,
  sessionId: number,
  present: ReadonlySet<number>,
): Promise<CheckInSaveResult> {
  const { rows } = await client.query<{
    id: string;
    status: string;
    member_name: string;
  }>(
    `SELECT b.id, b.status, u.first_name || ' ' || u.last_name AS member_name
     FROM bookings b
     JOIN users u ON u.id = b.user_id
     WHERE b.class_session_id = $1 AND b.status IN ${HOLDS_A_PLACE}
     ORDER BY b.id`,
    [sessionId],
  );

  const result: CheckInSaveResult = { checkedIn: 0, undone: 0, refused: [] };
  for (const row of rows) {
    const id = Number(row.id);
    const wanted = present.has(id);
    if (wanted === (row.status === "checked_in")) continue;

    const done = wanted
      ? await checkInBooking(client, id)
      : await undoCheckIn(client, id);
    if (!done.ok) result.refused.push(row.member_name);
    else if (wanted) result.checkedIn += 1;
    else result.undone += 1;
  }
  return result;
}

export type MoveResult = { ok: true } | Refused;

/** Whether the membership that paid for a booking also covers `day`, which a move needs. */
async function coversDay(client: PoolClient, membershipId: string, day: string) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM memberships m WHERE m.id = $1 AND ${coversDate("$2::date")}`,
    [membershipId, day],
  );
  return rowCount !== 0;
}

export type MoveTargets = {
  booking: { id: string; member_name: string; session_id: string };
  classes: (ClassSession & { people: WeekBooking[] })[];
};

/**
 * Where a booking can move, by moveBooking's own rules and writing nothing:
 * the other classes of its week that have not ended, on a day the member has
 * no other class, that the membership that paid covers. A full class is in,
 * as a move may go over capacity. None once the booking's own class has
 * ended. Null for an unknown or cancelled booking.
 */
export async function moveTargets(
  client: PoolClient,
  bookingId: number,
): Promise<MoveTargets | null> {
  const { rows } = await client.query<{
    user_id: string;
    member_name: string;
    session_id: string;
    membership_id: string;
    day: string;
    movable: boolean;
  }>(
    `SELECT b.user_id, u.first_name || ' ' || u.last_name AS member_name,
            b.class_session_id AS session_id, b.membership_id,
            to_char(s.starts_at, 'YYYY-MM-DD') AS day,
            b.status = 'booked' AND s.ends_at >= now() AS movable
     FROM bookings b
     JOIN users u ON u.id = b.user_id
     JOIN class_sessions s ON s.id = b.class_session_id
     WHERE b.id = $1 AND b.status <> 'cancelled'`,
    [bookingId],
  );
  if (rows.length === 0) return null;
  const from = rows[0];
  const booking = { id: String(bookingId), member_name: from.member_name, session_id: from.session_id };
  if (!from.movable) return { booking, classes: [] };

  const week = weekStart(from.day);
  const [classes, bookings] = await Promise.all([
    listSessionsForWeek(week, client),
    listWeekBookings(week, client),
  ]);
  const open: MoveTargets["classes"] = [];
  for (const c of classes) {
    if (c.id === from.session_id || c.status === "cancelled" || c.is_past) continue;
    const session = { ok: true as const, capacity: c.capacity, day: c.day, started: false, ended: false };
    if (await placeRefused(client, from.user_id, Number(c.id), session, bookingId)) continue;
    if (!(await coversDay(client, from.membership_id, c.day))) continue;
    open.push({ ...c, people: bookings.filter((b) => b.session_id === c.id) });
  }
  return { booking, classes: open };
}

/**
 * Moves a booking to another class by updating it in place: the same booking,
 * the same membership and the same visit, on a different class. Nothing is
 * refunded or spent, so this is not a cancel and a rebook - and a member who
 * owes money can still be moved, because a move is not a new promise to pay.
 *
 * Only a booking whose class has not ended moves. With check-in off, a booking
 * on a finished class still reads as booked, but the class happened: moving it
 * would rewrite who came and spend the visit again later.
 *
 * The destination still has to meet the rules a booking meets, but one: the
 * class is running and the member has no other class that day. It may be
 * full, as staff can put someone over capacity.
 * The membership that paid must also cover the new day. When it does not, the
 * move is refused rather than quietly charging a different membership, and
 * staff cancel and book instead.
 */
export async function moveBooking(
  client: PoolClient,
  bookingId: number,
  targetSessionId: number,
): Promise<MoveResult> {
  const userId = await lockMemberOf(client, "bookings", bookingId);
  if (userId === null) return { ok: false, error: "Άγνωστη κράτηση." };

  // Re-read under the member lock: it may have been cancelled or moved since.
  const { rows: booking } = await client.query<{
    status: string;
    class_session_id: string;
    membership_id: string;
    ended: boolean;
  }>(
    `SELECT b.status, b.class_session_id, b.membership_id, s.ends_at < now() AS ended
     FROM bookings b
     JOIN class_sessions s ON s.id = b.class_session_id
     WHERE b.id = $1 FOR UPDATE OF b`,
    [bookingId],
  );
  if (booking.length === 0) return { ok: false, error: "Άγνωστη κράτηση." };
  const from = booking[0];
  if (from.status !== "booked" || from.ended) {
    return {
      ok: false,
      error: "Μετακινείται μόνο κράτηση που δεν έχει γίνει ακόμη.",
    };
  }
  if (Number(from.class_session_id) === targetSessionId) return { ok: true };

  const target = await lockSession(client, targetSessionId);
  if (!target.ok) return target;
  if (target.ended) return { ok: false, error: "Το μάθημα έχει ήδη γίνει." };

  const refused = await placeRefused(
    client,
    userId,
    targetSessionId,
    target,
    bookingId,
  );
  if (refused) return refused;

  if (!(await coversDay(client, from.membership_id, target.day))) {
    return {
      ok: false,
      error:
        "Η συνδρομή αυτής της κράτησης δεν καλύπτει εκείνη την ημέρα. Ακύρωσε και κάνε νέα κράτηση.",
    };
  }

  await client.query(
    `DELETE FROM bookings
     WHERE user_id = $1 AND class_session_id = $2 AND status = 'cancelled'`,
    [userId, targetSessionId],
  );
  await client.query(
    "UPDATE bookings SET class_session_id = $1 WHERE id = $2",
    [targetSessionId, bookingId],
  );

  return { ok: true };
}

/**
 * Deletes an unpaid membership and all its bookings. Refused for a paid one,
 * and for one with a booking on a class that has started or a check-in.
 */
export async function voidUnpaidMembership(
  client: PoolClient,
  membershipId: number,
): Promise<{ ok: true; userId: string } | Refused> {
  const userId = await lockMemberOf(client, "memberships", membershipId);
  if (userId === null) return { ok: false, error: "Άγνωστη συνδρομή." };

  // Re-read under the member lock: it could have been paid since.
  const { rows: row } = await client.query<{
    paid: boolean;
    amount_cents: number;
  }>(
    "SELECT paid_on IS NOT NULL AS paid, amount_cents FROM memberships WHERE id = $1 FOR UPDATE",
    [membershipId],
  );
  if (row.length === 0) return { ok: false, error: "Άγνωστη συνδρομή." };
  if (row[0].paid) {
    return {
      ok: false,
      error:
        "Η συνδρομή καταγράφει χρήματα που εισπράχθηκαν. Κάνε την ανενεργή αντί να τη διαγράψεις.",
    };
  }

  const { rows: attended } = await client.query<{ day: string }>(
    `SELECT to_char(s.starts_at, 'DD/MM') AS day
     FROM bookings b JOIN class_sessions s ON s.id = b.class_session_id
     WHERE b.membership_id = $1 AND b.status <> 'cancelled'
       AND (s.starts_at <= now() OR b.status = 'checked_in')
     ORDER BY s.starts_at LIMIT 1`,
    [membershipId],
  );
  if (attended.length > 0) {
    return {
      ok: false,
      error: `Το μέλος έκανε ήδη μάθημα (${attended[0].day}) με αυτή τη συνδρομή και χρωστάει ${formatMoney(row[0].amount_cents)}. Δεν διαγράφεται, μόνο εξοφλείται.`,
    };
  }

  await client.query("DELETE FROM bookings WHERE membership_id = $1", [
    membershipId,
  ]);
  await client.query("DELETE FROM memberships WHERE id = $1", [membershipId]);
  return { ok: true, userId };
}

export type CancelSessionResult =
  | { ok: true; cancelled: number; voided: number; notice: string }
  | Refused;

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** What staff are told once a class is cancelled. */
function cancelNotice(cancelled: number, voided: number): string {
  const total = cancelled + voided;
  if (total === 0) return "Το μάθημα ακυρώθηκε. Δεν είχε κρατήσεις.";
  const gone =
    voided > 0
      ? ` Διαγράφηκαν ${count(voided, "ανεξόφλητη συνδρομή", "ανεξόφλητες συνδρομές")} που είχαν γίνει μόνο γι' αυτό.`
      : "";
  return `Το μάθημα ακυρώθηκε, μαζί με ${count(total, "κράτηση", "κρατήσεις")}. Οι επισκέψεις επιστράφηκαν.${gone}`;
}

/**
 * Cancels a class and gives back what its bookings spent. The gym called it
 * off, not the members, so nobody should lose a visit to it or keep owing for
 * a class that never ran: every booking not yet attended is cancelled through
 * cancelBooking, and when that leaves an unpaid membership with nothing on it
 * - a promise made for this class alone - the membership is voided too. A
 * checked-in booking is left alone, because that one happened. Making the
 * class scheduled again brings none of it back: staff book again.
 *
 * The members booked on it are locked before the class row, the house order.
 * Once the class is marked cancelled nobody can book onto it, so the bookings
 * are read after that; one that landed in between is still picked up, and
 * cancelBooking takes its member's lock itself.
 */
export async function cancelSession(
  client: PoolClient,
  sessionId: number,
): Promise<CancelSessionResult> {
  await client.query(
    `SELECT 1 FROM users
     WHERE id IN (
       SELECT user_id FROM bookings
       WHERE class_session_id = $1 AND status = 'booked'
     )
     ORDER BY id FOR UPDATE`,
    [sessionId],
  );

  const { rowCount } = await client.query(
    "UPDATE class_sessions SET status = 'cancelled' WHERE id = $1",
    [sessionId],
  );
  if (rowCount === 0) return { ok: false, error: "Άγνωστο μάθημα." };

  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM bookings
     WHERE class_session_id = $1 AND status = 'booked'
     ORDER BY id`,
    [sessionId],
  );

  let cancelled = 0;
  let voided = 0;
  for (const b of rows) {
    const r = await cancelAndVoid(client, Number(b.id));
    if (!r.ok) continue;
    if (r.voided) voided += 1;
    else cancelled += 1;
  }
  return { ok: true, cancelled, voided, notice: cancelNotice(cancelled, voided) };
}
