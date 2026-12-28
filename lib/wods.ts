import "server-only";

import type { PoolClient } from "pg";

import { MEMBER_HISTORY_MONTHS, type SessionWod } from "@/lib/class-sessions";
import { db, hasPgCode, type Queryable } from "@/lib/db";
import { todayInGym } from "@/lib/gym-time";
import { type Fields, type FormError, parseId } from "@/lib/utils";

export type Wod = SessionWod;

const COLUMNS = `w.id, w.title, w.description, w.time_cap_seconds,
  w.published_at IS NOT NULL AS published`;

export async function getWod(
  rawId: string,
  runner: Queryable = db(),
): Promise<Wod | null> {
  const id = parseId(rawId);
  if (id === null) return null;

  const { rows } = await runner.query<Wod>(
    `SELECT ${COLUMNS} FROM wods w WHERE w.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** The day of each class that does this WOD, earliest first. */
export async function wodDays(
  id: string,
  runner: Queryable = db(),
): Promise<string[]> {
  const { rows } = await runner.query<{ day: string }>(
    `SELECT to_char(starts_at, 'YYYY-MM-DD') AS day
     FROM class_sessions WHERE wod_id = $1 ORDER BY starts_at`,
    [id],
  );
  return rows.map((r) => r.day);
}

/**
 * The WODs no class does, newest first: written ahead, or taken off every
 * class since. A week shows WODs through its classes, so without this list
 * nobody could find these again.
 */
export async function listSpareWods(runner: Queryable = db()): Promise<Wod[]> {
  const { rows } = await runner.query<Wod>(
    `SELECT ${COLUMNS} FROM wods w
     WHERE NOT EXISTS (SELECT 1 FROM class_sessions s WHERE s.wod_id = w.id)
     ORDER BY w.created_at DESC, w.id DESC
     LIMIT 50`,
  );
  return rows;
}

export type MemberWod = Omit<Wod, "published">;

/**
 * The published WODs of the classes memberSchedule() sends, which name them by
 * wod_id. A list of their own, so a workout that four classes share is sent
 * once.
 */
export async function memberWods(
  today = todayInGym(),
  runner: Queryable = db(),
): Promise<MemberWod[]> {
  const { rows } = await runner.query<MemberWod>(
    `SELECT w.id, w.title, w.description, w.time_cap_seconds
     FROM wods w
     WHERE w.published_at IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM class_sessions s
         WHERE s.wod_id = w.id
           AND s.starts_at >= date_trunc('month', $1::date) - make_interval(months => $2)
       )
     ORDER BY w.id`,
    [today, MEMBER_HISTORY_MONTHS],
  );
  return rows;
}

type ParsedWod = {
  title: string | null;
  description: string;
  timeCapSeconds: number | null;
  published: boolean;
};

function parseFields(get: Fields): ParsedWod | Required<FormError> {
  const value = (key: string) => get(key).trim();

  const description = value("description");
  if (!description) {
    return { field: "description", error: "Γράψε την προπόνηση." };
  }
  if (description.length > 5000) {
    return { field: "description", error: "Η προπόνηση χωράει έως 5000 χαρακτήρες." };
  }

  const title = value("title");
  if (title.length > 150) {
    return { field: "title", error: "Ο τίτλος χωράει έως 150 χαρακτήρες." };
  }

  const minutes = value("time_cap_minutes").replace(",", ".");
  const seconds = Number(minutes) * 60;
  if (minutes && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400)) {
    return { field: "time_cap_minutes", error: "Δώσε το time cap σε λεπτά, π.χ. 12." };
  }

  return {
    title: title || null,
    description,
    timeCapSeconds: minutes ? seconds : null,
    published: value("status") === "published",
  };
}

const ids = (raw: readonly unknown[]) => [
  ...new Set(raw.map((v) => parseId(String(v))).filter((n) => n !== null)),
];

/** Locks the ticked classes, or returns the form error when one is gone. */
async function missingClass(
  client: PoolClient,
  classIds: number[],
): Promise<Required<FormError> | null> {
  const { rowCount } = await client.query(
    "SELECT 1 FROM class_sessions WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE",
    [classIds],
  );
  return rowCount === classIds.length
    ? null
    : {
        field: "class_ids",
        error: "Ένα από τα μαθήματα δεν υπάρχει πια. Διάλεξε ξανά.",
      };
}

/**
 * Adds a WOD and gives it to the ticked classes, replacing any they had, or
 * says why not. Changing the workout of one class out of several is this too:
 * a new WOD ticked for that class alone, which leaves the shared one as it is.
 * `client` must already be inside a transaction.
 */
export async function createWod(
  client: PoolClient,
  adminId: number,
  get: Fields,
  rawClassIds: readonly unknown[],
): Promise<FormError | { id: string }> {
  const f = parseFields(get);
  if ("error" in f) return f;
  const classIds = ids(rawClassIds);
  const gone = await missingClass(client, classIds);
  if (gone) return gone;

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO wods (title, description, time_cap_seconds, published_at, created_by)
     VALUES ($1, $2, $3, CASE WHEN $4::boolean THEN now() END, $5)
     RETURNING id`,
    [f.title, f.description, f.timeCapSeconds, f.published, adminId],
  );
  await client.query(
    "UPDATE class_sessions SET wod_id = $1 WHERE id = ANY($2::bigint[])",
    [rows[0].id, classIds],
  );
  return { id: rows[0].id };
}

/**
 * Saves a WOD for every class that does it, and which classes those are, or
 * says why not. `rawShownIds` are the classes the form listed: one of them left
 * unticked loses the WOD, and any other class keeps it, since the form shows
 * one week and the WOD may also be in another.
 * `client` must already be inside a transaction.
 */
export async function updateWod(
  client: PoolClient,
  id: number,
  get: Fields,
  rawClassIds: readonly unknown[],
  rawShownIds: readonly unknown[],
): Promise<FormError | undefined> {
  const f = parseFields(get);
  if ("error" in f) return f;
  const classIds = ids(rawClassIds);
  const gone = await missingClass(client, classIds);
  if (gone) return gone;

  const { rowCount } = await client.query(
    `UPDATE wods SET
       title = $1, description = $2, time_cap_seconds = $3,
       published_at = CASE WHEN $4::boolean THEN coalesce(published_at, now()) END
     WHERE id = $5`,
    [f.title, f.description, f.timeCapSeconds, f.published, id],
  );
  if (rowCount === 0) return { error: "Άγνωστο WOD." };

  await client.query(
    `UPDATE class_sessions SET wod_id = NULL
     WHERE wod_id = $1 AND id = ANY($2::bigint[]) AND id <> ALL($3::bigint[])`,
    [id, ids(rawShownIds), classIds],
  );
  await client.query(
    `UPDATE class_sessions SET wod_id = $1
     WHERE id = ANY($2::bigint[]) AND wod_id IS DISTINCT FROM $1`,
    [id, classIds],
  );
  return undefined;
}

/** Shows a WOD to members, or takes it back to a draft. */
export async function publishWod(
  id: number,
  published: boolean,
  runner: Queryable = db(),
): Promise<FormError | undefined> {
  const { rowCount } = await runner.query(
    `UPDATE wods
     SET published_at = CASE WHEN $2::boolean THEN coalesce(published_at, now()) END
     WHERE id = $1`,
    [id, published],
  );
  return rowCount === 0 ? { error: "Άγνωστο WOD." } : undefined;
}

/** Deletes a WOD no class does, or says why not. */
export async function deleteWod(
  id: number,
  runner: Queryable = db(),
): Promise<FormError | undefined> {
  const deleted = await runner
    .query("DELETE FROM wods WHERE id = $1", [id])
    .catch((err: unknown) => {
      if (hasPgCode(err, "23503")) return null;
      throw err;
    });
  if (deleted === null) {
    return {
      error:
        "Το WOD χρησιμοποιείται σε μαθήματα και δεν μπορεί να διαγραφεί. Βγάλε το πρώτα από αυτά.",
    };
  }
  return deleted.rowCount === 0 ? { error: "Άγνωστο WOD." } : undefined;
}
