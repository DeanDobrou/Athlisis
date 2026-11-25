import "server-only";

import type { PoolClient } from "pg";

import { listRenewals } from "@/lib/dashboard";
import {
  db,
  hasPgCode,
  likeLiteral,
  memberSearch,
  type Page,
  paginate,
  type Queryable,
} from "@/lib/db";
import {
  CURRENT_FILTER,
  isMembershipState,
  isMembershipStatus,
  isPaymentMethod,
  type BillingInterval,
  type MembershipState,
  type MembershipStatus,
  type PaymentFilter,
  type PaymentMethod,
} from "@/lib/enums";
import { formatDate, isRealDate, todayInGym } from "@/lib/gym-time";
import { formatCents, parsePriceToCents } from "@/lib/money";
import {
  coversWithVisit,
  finished,
  HOLDS_A_PLACE,
  lockMemberOf,
  membershipState,
  periodEndsOn,
} from "@/lib/rules";
import {
  type Fields,
  type FormError,
  jsonFields,
  parseId,
  patchedFields,
} from "@/lib/utils";

export type Membership = {
  id: string;
  user_id: string;
  plan_id: string;
  plan_name: string;
  member_name: string;
  billing_interval: BillingInterval;
  status: MembershipStatus;
  starts_on: string;
  ends_on: string | null;
  visits_remaining: number | null;
  amount_cents: number;
  method: PaymentMethod;
  paid_on: string | null;
  state: MembershipState;
};

export type Overlap = {
  plan_name: string;
  starts_on: string;
  ends_on: string | null;
};

/**
 * The membership a new period would overlap, if any: `planId` starting on
 * `startsOn` for this member. Two periods of one member must not overlap, or
 * the same weeks are sold twice. The membership form and the booking that
 * creates a period on a promise both ask this, so the web and the app can only
 * ever decide it one way. Callers hold the member lock, like every other
 * per-member rule.
 *
 * Only periods take part: a dated month or year, or an unlimited pass with no
 * end. A visit pack is consumed by count, not by the calendar, so it may sit
 * beside anything - the August case in section 8.
 *
 * Only a period the member can still use blocks: active, and unlimited or with
 * visits left. A member who spends all twelve visits by the 20th starts the
 * next month then, on a promise or in cash, and that is a renewal, not a
 * mistake. That is also why this is not an exclusion constraint: a cancellation
 * hands a visit back to the old period, and a constraint reading
 * visits_remaining would then fail the cancellation.
 *
 * Periods are compared end-exclusive, so a renewal may start on the day the
 * last one ends. `excludeId` leaves out the row being edited.
 */
export async function findOverlap(
  runner: Queryable,
  userId: number,
  planId: number,
  startsOn: string,
  excludeId: number | null = null,
): Promise<Overlap | null> {
  const { rows } = await runner.query<Overlap>(
    `SELECT p.name AS plan_name,
            to_char(m.starts_on, 'YYYY-MM-DD') AS starts_on,
            to_char(m.ends_on, 'YYYY-MM-DD') AS ends_on
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     JOIN plans np ON np.id = $2
     WHERE m.user_id = $1 AND m.id IS DISTINCT FROM $4::bigint
       AND m.status = 'active'
       AND (m.ends_on IS NOT NULL OR m.visits_remaining IS NULL)
       AND (m.visits_remaining IS NULL OR m.visits_remaining > 0)
       AND (np.billing_interval <> 'one_time' OR np.visits IS NULL)
       AND daterange(m.starts_on, m.ends_on, '[)')
           && daterange($3::date, ${periodEndsOn("$3", "np")}, '[)')
     ORDER BY m.starts_on
     LIMIT 1`,
    [userId, planId, startsOn, excludeId],
  );
  return rows[0] ?? null;
}

/** The period in the way, as staff read it: 3 per week 07/09/2026 - 07/10/2026. */
export function describeOverlap(o: Overlap): string {
  const end = o.ends_on ? formatDate(o.ends_on) : "χωρίς λήξη";
  return `${o.plan_name} ${formatDate(o.starts_on)} - ${end}`;
}

const COLUMNS = `m.id, m.user_id, m.plan_id, p.name AS plan_name,
  u.first_name || ' ' || u.last_name AS member_name,
  p.billing_interval, m.status,
  to_char(m.starts_on, 'YYYY-MM-DD') AS starts_on,
  to_char(m.ends_on, 'YYYY-MM-DD') AS ends_on,
  m.visits_remaining,
  m.amount_cents, m.method,
  to_char(m.paid_on, 'YYYY-MM-DD') AS paid_on,
  ${membershipState()} AS state`;

export async function listMembershipsForMember(
  userId: number,
): Promise<Membership[]> {
  const { rows } = await db().query<Membership>(
    `SELECT ${COLUMNS}
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     JOIN users u ON u.id = m.user_id
     WHERE m.user_id = $1
     ORDER BY m.starts_on DESC, m.id DESC`,
    [userId],
  );
  return rows;
}

export async function getMembership(rawId: string): Promise<Membership | null> {
  const id = parseId(rawId);
  if (id === null) return null;

  const { rows } = await db().query<Membership>(
    `SELECT ${COLUMNS}
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     JOIN users u ON u.id = m.user_id
     WHERE m.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export type MembershipDetail = Membership & {
  plan_visits: number | null;
  recorded_by: string | null;
  recorded_by_name: string | null;
  bookings_held: number;
  first_booking: { day: string; start_time: string } | null;
};

/**
 * One membership as the phone's Συνδρομή sheet shows it: the plan's own visit
 * count, who took the money, how many bookings hold a place on it, and the
 * first of them, the class that opened an unpaid one.
 */
export async function getMembershipDetail(
  id: number,
  runner: Queryable = db(),
): Promise<MembershipDetail | null> {
  const { rows } = await runner.query<MembershipDetail>(
    `SELECT ${COLUMNS}, p.visits AS plan_visits, m.recorded_by,
            r.first_name || ' ' || r.last_name AS recorded_by_name,
            (SELECT count(*)::int FROM bookings b
             WHERE b.membership_id = m.id
               AND b.status IN ${HOLDS_A_PLACE}) AS bookings_held,
            (SELECT json_build_object(
                      'day', to_char(s.starts_at, 'YYYY-MM-DD'),
                      'start_time', to_char(s.starts_at, 'HH24:MI'))
             FROM bookings b
             JOIN class_sessions s ON s.id = b.class_session_id
             WHERE b.membership_id = m.id AND b.status IN ${HOLDS_A_PLACE}
             ORDER BY b.booked_at, b.id
             LIMIT 1) AS first_booking
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     JOIN users u ON u.id = m.user_id
     LEFT JOIN users r ON r.id = m.recorded_by
     WHERE m.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function countMemberships(userId: number): Promise<number> {
  const { rows } = await db().query<{ count: string }>(
    "SELECT count(*) AS count FROM memberships WHERE user_id = $1",
    [userId],
  );
  return Number(rows[0].count);
}

/** Whether a membership covers today with a visit left, paid or not. */
export async function hasCoverageToday(
  userId: number,
  runner: Queryable = db(),
): Promise<boolean> {
  const { rows } = await runner.query<{ covered: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM memberships m
       WHERE m.user_id = $1 AND ${coversWithVisit("current_date")}
     ) AS covered`,
    [userId],
  );
  return rows[0].covered;
}

export type MemberMembership = {
  id: string;
  plan_name: string;
  starts_on: string;
  ends_on: string | null;
  visits_remaining: number | null;
  owed_cents: number | null;
  state: MembershipState;
};

/**
 * A member's own memberships as their phone shows them: a period not yet
 * over, a pack with visits left, and anything still owed or due on a later
 * pay date. Ended periods, used-up packs and inactive rows are left out.
 */
export async function memberMemberships(
  userId: number,
  runner: Queryable = db(),
): Promise<MemberMembership[]> {
  const { rows } = await runner.query<MemberMembership>(
    `SELECT m.id, p.name AS plan_name,
            to_char(m.starts_on, 'YYYY-MM-DD') AS starts_on,
            to_char(m.ends_on, 'YYYY-MM-DD') AS ends_on,
            m.visits_remaining,
            CASE WHEN m.paid_on IS NULL THEN m.amount_cents END AS owed_cents,
            ${membershipState()} AS state
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     WHERE m.user_id = $1 AND m.status = 'active'
       AND (m.paid_on IS NULL OR m.paid_on > current_date OR NOT ${finished()})
     ORDER BY m.starts_on, m.id`,
    [userId],
  );
  return rows;
}

export type MemberPastMembership = {
  id: string;
  plan_name: string;
  starts_on: string;
  ends_on: string | null;
  visits_remaining: number | null;
  amount_cents: number;
  method: PaymentMethod;
  paid_on: string;
};

export const HISTORY_PAGE_SIZE = 20;

/**
 * Keyset paging over memberships newest first, by (starts_on, id): a page's
 * `next` cursor, sent back as `before`, as [starts_on, id]. Null for no
 * cursor (the first page), undefined for one this file never returned.
 */
function readCursor(before: string | null): [string, string] | null | undefined {
  if (before === null) return null;
  const match = /^(\d{4}-\d{2}-\d{2})_(\d+)$/.exec(before);
  return match ? [match[1], match[2]] : undefined;
}

/** Rows fetched with one more than `limit`, as a page and the cursor after it (null on the last). */
function toPage<T extends { id: string; starts_on: string }>(rows: T[], limit: number) {
  const memberships = rows.slice(0, limit);
  const last = memberships[memberships.length - 1];
  return { memberships, next: rows.length > limit && last ? `${last.starts_on}_${last.id}` : null };
}

/**
 * A member's own past memberships for their phone, newest first: the paid
 * ones memberMemberships() leaves out, so a period that has ended or a pack
 * used up. An unpaid one stays in memberMemberships() until it is collected,
 * and a scheduled one until its pay date.
 *
 * A page at a time (see readCursor). Null for a `before` that is not a
 * cursor this returned.
 */
export async function memberHistory(
  userId: number,
  before: string | null,
  runner: Queryable = db(),
  limit = HISTORY_PAGE_SIZE,
): Promise<{ memberships: MemberPastMembership[]; next: string | null } | null> {
  const cursor = readCursor(before);
  if (cursor === undefined) return null;

  const { rows } = await runner.query<MemberPastMembership>(
    `SELECT m.id, p.name AS plan_name,
            to_char(m.starts_on, 'YYYY-MM-DD') AS starts_on,
            to_char(m.ends_on, 'YYYY-MM-DD') AS ends_on,
            m.visits_remaining, m.amount_cents, m.method,
            to_char(m.paid_on, 'YYYY-MM-DD') AS paid_on
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     WHERE m.user_id = $1 AND m.status = 'active'
       AND m.paid_on <= current_date AND ${finished()}
       AND ($2::date IS NULL OR (m.starts_on, m.id) < ($2::date, $3::bigint))
     ORDER BY m.starts_on DESC, m.id DESC
     LIMIT $4`,
    [userId, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
  );
  return toPage(rows, limit);
}

export type MembershipFilter = {
  q?: string;
  state?: string;
  plan?: string;
  paid?: string;
  page?: string;
};

/** Each payment filter as SQL, matching what the grid's Πληρωμή column shows. */
export const PAYMENT_WHERE: Record<PaymentFilter, string> = {
  unpaid: "m.paid_on IS NULL",
  free: "m.amount_cents = 0",
  later: "m.amount_cents > 0 AND m.paid_on > current_date",
  paid: "m.amount_cents > 0 AND m.paid_on <= current_date",
};

export async function listMemberships(
  filter: MembershipFilter = {},
): Promise<Page<Membership>> {
  const { from, values } = filteredFrom(filter);
  return paginate<Membership>(
    COLUMNS,
    from,
    "m.starts_on DESC, m.id DESC",
    values,
    filter.page,
  );
}

/** `ending` is the membership's place in listRenewals(), so the phone keeps that order; null if not there. */
export type ListedMembership = Membership & { ending: number | null };

/** How many memberships one page of the phone's Όλες holds. */
export const ALL_PAGE_SIZE = 50;

/**
 * The phone's Συνδρομές chips, matching `q`: every membership not over yet
 * (owed, due later, starting later, running) and any the renewals list holds,
 * all at once, which is about one per member whatever the history.
 */
export async function currentMemberships(
  q: string,
  runner: Queryable = db(),
): Promise<ListedMembership[]> {
  const ending = (await listRenewals(runner)).map((r) => r.id);
  const values: unknown[] = [ending];
  if (q.trim()) values.push(`%${likeLiteral(q.trim())}%`);
  const { rows } = await runner.query<Membership>(
    `SELECT ${COLUMNS}
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     JOIN users u ON u.id = m.user_id
     WHERE (${membershipState()} NOT IN ('completed', 'inactive') OR m.id = ANY($1::bigint[]))
       ${q.trim() ? `AND ${memberSearch("$2")}` : ""}
     ORDER BY m.starts_on DESC, m.id DESC`,
    values,
  );
  const place = new Map(ending.map((id, i) => [id, i]));
  return rows.map((m) => ({ ...m, ending: place.get(m.id) ?? null }));
}

/**
 * The phone's Όλες: every membership matching `q`, newest first, a page at a
 * time (see readCursor). Null for a `before` this did not return.
 */
export async function membershipPage(
  q: string,
  before: string | null,
  runner: Queryable = db(),
  limit = ALL_PAGE_SIZE,
): Promise<{ memberships: Membership[]; next: string | null } | null> {
  const cursor = readCursor(before);
  if (cursor === undefined) return null;
  const values: unknown[] = [cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1];
  if (q.trim()) values.push(`%${likeLiteral(q.trim())}%`);
  const { rows } = await runner.query<Membership>(
    `SELECT ${COLUMNS}
     FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     JOIN users u ON u.id = m.user_id
     WHERE ($1::date IS NULL OR (m.starts_on, m.id) < ($1::date, $2::bigint))
       ${q.trim() ? `AND ${memberSearch("$4")}` : ""}
     ORDER BY m.starts_on DESC, m.id DESC
     LIMIT $3`,
    values,
  );
  return toPage(rows, limit);
}

/** The FROM and WHERE for the memberships matching `filter`'s search, state, plan and payment. */
function filteredFrom(filter: MembershipFilter): {
  from: string;
  values: unknown[];
} {
  const where: string[] = [];
  const values: unknown[] = [];

  if (filter.q) {
    values.push(`%${likeLiteral(filter.q)}%`);
    where.push(memberSearch(`$${values.length}`));
  }
  if (filter.state === CURRENT_FILTER) {
    where.push(`${membershipState()} IN ('active', 'scheduled')`);
  } else if (filter.state && isMembershipState(filter.state)) {
    values.push(filter.state);
    where.push(`${membershipState()} = $${values.length}`);
  }
  const planId = Number(filter.plan);
  if (Number.isSafeInteger(planId) && planId > 0) {
    values.push(planId);
    where.push(`m.plan_id = $${values.length}`);
  }
  if (filter.paid && Object.hasOwn(PAYMENT_WHERE, filter.paid)) {
    where.push(PAYMENT_WHERE[filter.paid as PaymentFilter]);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const from = `FROM memberships m
     JOIN plans p ON p.id = m.plan_id
     JOIN users u ON u.id = m.user_id
     ${whereSql}`;
  return { from, values };
}

type ParsedMembership = {
  userId: number;
  planId: number;
  status: string;
  startsOn: string;
  amountCents: number;
  method: string;
  paidOn: string | null;
};

function parseFields(get: Fields): ParsedMembership | Required<FormError> {
  const value = (key: string) => get(key).trim();

  const userId = parseId(value("user_id"));
  if (userId === null) return { field: "user_id", error: "Διάλεξε μέλος." };

  const planId = parseId(value("plan_id"));
  if (planId === null) return { field: "plan_id", error: "Διάλεξε πακέτο." };

  const status = value("status");
  if (!isMembershipStatus(status)) {
    return { field: "status", error: "Διάλεξε κατάσταση." };
  }

  const startsOn = value("starts_on");
  if (!isRealDate(startsOn)) {
    return { field: "starts_on", error: "Δώσε υπαρκτή ημερομηνία έναρξης." };
  }

  // Zero is allowed and means granted rather than sold.
  const amountCents = parsePriceToCents(value("amount"));
  if (amountCents === null) {
    return { field: "amount", error: "Δώσε ποσό όπως 60 ή 60,50." };
  }

  const method = value("method");
  if (!isPaymentMethod(method)) {
    return { field: "method", error: "Διάλεξε τρόπο πληρωμής." };
  }

  // Blank is the money not collected yet, which reads as Unpaid; a later day reads as Scheduled.
  const paidOn = value("paid_on");
  if (paidOn && !isRealDate(paidOn)) {
    return { field: "paid_on", error: "Δώσε υπαρκτή ημερομηνία πληρωμής ή καθάρισέ τη αν είναι ανεξόφλητη." };
  }

  return {
    userId,
    planId,
    status,
    startsOn,
    amountCents,
    method,
    // A free period with no date is saved as paid today.
    paidOn: paidOn || (amountCents === 0 ? todayInGym() : null),
  };
}

function overlapRefusal(clash: Overlap): Required<FormError> {
  return {
    field: "starts_on",
    error: `Επικαλύπτεται με τη συνδρομή ${describeOverlap(clash)}. Άλλαξε την έναρξη ή κάνε εκείνη ανενεργή.`,
  };
}

const UNKNOWN_MEMBER = { field: "user_id", error: "Άγνωστο μέλος." };

/** The refusal for a `paid` that is not true or false, a `paid_on` that is not text, or both sent; else null. */
function payProblem(body: Record<string, unknown>): Required<FormError> | null {
  const { paid } = body;
  if (paid !== undefined && typeof paid !== "boolean") {
    return { field: "paid", error: "Μη έγκυρο αίτημα." };
  }
  if (!Object.hasOwn(body, "paid_on")) return null;
  return typeof body.paid_on !== "string" || paid !== undefined
    ? { field: "paid_on", error: "Μη έγκυρο αίτημα." }
    : null;
}

/**
 * Records a membership from the phone: the web form's fields as text, with
 * `paid` true for collected today, or `paid_on` for a pay date such as the
 * period's end. `client` must already be inside a transaction.
 */
export async function postMembership(
  client: PoolClient,
  body: Record<string, unknown>,
  adminId: number,
): Promise<FormError | { userId: number; id: string }> {
  const invalid = payProblem(body);
  if (invalid) return invalid;
  const { paid } = body;
  const sent = jsonFields(body);
  return createMembership(
    client,
    (key) =>
      key === "paid_on" && paid !== undefined
        ? paid
          ? todayInGym()
          : ""
        : sent(key),
    adminId,
  );
}

/**
 * Records a membership, with `adminId` as who took the money when it is paid.
 * `client` must already be inside a transaction.
 */
export async function createMembership(
  client: PoolClient,
  get: Fields,
  adminId: number,
): Promise<FormError | { userId: number; id: string }> {
  const f = parseFields(get);
  if ("error" in f) return f;

  const { rowCount: found } = await client.query(
    "SELECT 1 FROM users WHERE id = $1 FOR UPDATE",
    [f.userId],
  );
  if (!found) return UNKNOWN_MEMBER;

  if (f.status === "active") {
    const clash = await findOverlap(client, f.userId, f.planId, f.startsOn);
    if (clash) return overlapRefusal(clash);
  }

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO memberships
       (user_id, plan_id, status, starts_on, ends_on, visits_remaining,
        amount_cents, method, paid_on, recorded_by)
     SELECT $2, p.id, $3, $1::date, ${periodEndsOn("$1")}, p.visits,
            $5, $6, $7::date,
            CASE WHEN $7::date IS NULL THEN NULL ELSE $8::bigint END
     FROM plans p WHERE p.id = $4
     RETURNING id`,
    [
      f.startsOn,
      f.userId,
      f.status,
      f.planId,
      f.amountCents,
      f.method,
      f.paidOn,
      adminId,
    ],
  );
  return rows.length === 0
    ? { field: "plan_id", error: "Άγνωστο πακέτο." }
    : { userId: f.userId, id: rows[0].id };
}

/**
 * The visits a membership keeps after an edit, null for unlimited. `typed` is
 * what staff typed: null if they cleared the field, undefined if left as shown.
 */
export async function visitsAfterEdit(
  client: PoolClient,
  membershipId: number,
  planId: number,
  typed: number | null | undefined,
): Promise<{ ok: true; visits: number | null } | { ok: false; error: string }> {
  const { rows } = await client.query<{
    switched: boolean;
    kept: number | null;
    name: string;
    visits: number | null;
    used: number;
  }>(
    `SELECT m.plan_id <> p.id AS switched, m.visits_remaining AS kept,
            p.name, p.visits,
            (SELECT count(*)::int FROM bookings b
             WHERE b.membership_id = m.id AND b.status IN ${HOLDS_A_PLACE}) AS used
     FROM memberships m, plans p
     WHERE m.id = $1 AND p.id = $2`,
    [membershipId, planId],
  );
  if (rows.length === 0) return { ok: false, error: "Άγνωστο πακέτο." };
  const { switched, kept, name, visits, used } = rows[0];

  if (typeof typed === "number") return { ok: true, visits: typed };
  if (!switched) return { ok: true, visits: typed === null ? visits : kept };
  if (visits === null) return { ok: true, visits: null };
  if (used > visits) {
    return {
      ok: false,
      error: `Η συνδρομή έχει ${used} κρατήσεις και το πακέτο ${name} καλύπτει ${visits}. Διάλεξε πακέτο με τουλάχιστον ${used} επισκέψεις.`,
    };
  }
  return { ok: true, visits: visits - used };
}

/**
 * Saves a membership. Visits typed by staff win; a field still holding
 * `visits_shown` counts as untouched. Returns the member it now belongs to and
 * the one it belonged to before. `client` must already be inside a transaction.
 */
export async function updateMembership(
  client: PoolClient,
  id: number,
  get: Fields,
  adminId: number,
): Promise<FormError | { userId: number; previousUserId: string }> {
  const f = parseFields(get);
  if ("error" in f) return f;

  const rawVisits = get("visits_remaining").trim();
  const untouched = rawVisits === get("visits_shown").trim();
  let visitsRemaining: number | null | undefined = untouched ? undefined : null;
  if (rawVisits && !untouched) {
    const n = Number(rawVisits);
    if (!Number.isSafeInteger(n) || n < 0) {
      return { field: "visits_remaining", error: "Οι υπόλοιπες επισκέψεις πρέπει να είναι μηδέν ή ακέραιος αριθμός." };
    }
    visitsRemaining = n;
  }

  const { rowCount: found } = await client.query(
    "SELECT 1 FROM users WHERE id = $1 FOR UPDATE",
    [f.userId],
  );
  if (!found) return UNKNOWN_MEMBER;

  const { rows: before } = await client.query<{
    user_id: string;
    plan_id: string;
    status: string;
    starts_on: string;
  }>(
    `SELECT user_id, plan_id, status,
            to_char(starts_on, 'YYYY-MM-DD') AS starts_on
     FROM memberships WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (before.length === 0) return { error: "Άγνωστη συνδρομή." };
  const was = before[0];

  const periodChanged =
    was.user_id !== String(f.userId) ||
    was.plan_id !== String(f.planId) ||
    was.starts_on !== f.startsOn ||
    was.status !== f.status;
  if (f.status === "active" && periodChanged) {
    const clash = await findOverlap(client, f.userId, f.planId, f.startsOn, id);
    if (clash) return overlapRefusal(clash);
  }

  const visits = await visitsAfterEdit(client, id, f.planId, visitsRemaining);
  if (!visits.ok) return { field: "plan_id", error: visits.error };

  let rowCount: number | null;
  try {
    ({ rowCount } = await client.query(
      `UPDATE memberships m SET
         user_id = $2, plan_id = $4, status = $3, starts_on = $1::date,
         ends_on = ${periodEndsOn("$1")},
         visits_remaining = $5,
         amount_cents = $7, method = $8, paid_on = $9::date,
         recorded_by = CASE WHEN $9::date IS NULL THEN NULL
                            WHEN m.paid_on > current_date AND $9::date <= current_date
                              THEN $10::bigint
                            ELSE COALESCE(m.recorded_by, $10::bigint) END
       FROM plans p
       WHERE p.id = $4 AND m.id = $6`,
      [
        f.startsOn,
        f.userId,
        f.status,
        f.planId,
        visits.visits,
        id,
        f.amountCents,
        f.method,
        f.paidOn,
        adminId,
      ],
    ));
  } catch (err) {
    // The failed UPDATE aborts the transaction, so the caller's COMMIT rolls it back.
    if (
      hasPgCode(err, "23503") &&
      (err as { constraint?: string }).constraint ===
        "bookings_membership_belongs_to_member"
    ) {
      return {
        field: "user_id",
        error: "Η συνδρομή έχει ήδη κρατήσεις, οπότε δεν μπορεί να περάσει σε άλλο μέλος. Φτιάξε νέα συνδρομή για το σωστό μέλος.",
      };
    }
    throw err;
  }
  if (rowCount === 0) return { error: "Άγνωστη συνδρομή." };
  return { userId: f.userId, previousUserId: was.user_id };
}

/**
 * Saves what the phone sent and keeps the rest as stored: plan_id, status,
 * starts_on, amount, method and paid_on as the web form takes them, and `paid`
 * true to collect today (also over a later pay date) or false to clear the pay
 * date. A new plan sent without an amount takes
 * its price, as choosing it does on the web. `client` must already be inside a
 * transaction.
 */
export async function patchMembership(
  client: PoolClient,
  id: number,
  patch: Record<string, unknown>,
  adminId: number,
): Promise<FormError | { userId: number; previousUserId: string }> {
  const invalid = payProblem(patch);
  if (invalid) return invalid;
  const { paid } = patch;

  // Read under the member lock, so what was not sent is what is stored now.
  if ((await lockMemberOf(client, "memberships", id)) === null) {
    return { error: "Άγνωστη συνδρομή." };
  }
  const { rows } = await client.query<{
    user_id: string;
    plan_id: string;
    status: string;
    starts_on: string;
    amount_cents: number;
    method: string;
    paid_on: string | null;
  }>(
    `SELECT user_id, plan_id, status,
            to_char(starts_on, 'YYYY-MM-DD') AS starts_on,
            amount_cents, method,
            to_char(paid_on, 'YYYY-MM-DD') AS paid_on
     FROM memberships WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (rows.length === 0) return { error: "Άγνωστη συνδρομή." };
  const was = rows[0];
  if (paid === true && was.paid_on && was.paid_on <= todayInGym()) {
    return { error: `Η συνδρομή εξοφλήθηκε ήδη στις ${formatDate(was.paid_on)}.` };
  }

  const { plan_id, status, starts_on, method } = was;
  const planId = patchedFields(patch, { plan_id })("plan_id").trim();
  const newPlan = planId !== plan_id ? parseId(planId) : null;
  const price =
    newPlan === null
      ? undefined
      : (
          await client.query<{ price_cents: number }>(
            "SELECT price_cents FROM plans WHERE id = $1",
            [newPlan],
          )
        ).rows[0]?.price_cents;

  const sent = patchedFields(patch, {
    plan_id,
    status,
    starts_on,
    method,
    amount: formatCents(price ?? was.amount_cents),
    paid_on: was.paid_on,
  });
  const fixed: Record<string, string> = { user_id: was.user_id };
  if (paid !== undefined) fixed.paid_on = paid ? todayInGym() : "";
  return updateMembership(client, id, (key) => fixed[key] ?? sent(key), adminId);
}
