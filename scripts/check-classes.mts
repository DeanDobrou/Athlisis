/**
 * The class writes in lib/class-sessions.ts, run against the real database and
 * rolled back:  npm run check:classes
 */
import { check, client, newId, one, run } from "./check.mts";
import { booked, membership, MON, plan, TUE, user } from "./fixtures.mts";

const {
  copyLastWeek,
  copySession,
  createSession,
  deleteSession,
  restoreSession,
  updateSession,
} = await import("@/lib/class-sessions");
const { addDays } = await import("@/lib/gym-time");

await run(async () => {
  const type = (name: string) =>
    newId("INSERT INTO class_types (name) VALUES ($1) RETURNING id", [name]);
  const strength = await type("check-classes strength");
  const metcon = await type("check-classes metcon");
  const form =
    (over: Record<string, string> = {}) =>
    (key: string) =>
      ({
        day: MON,
        start_time: "10:00",
        end_time: "11:00",
        capacity: "8",
        notes: "",
        ...over,
      })[key] ?? "";
  const row = (id: string | number) =>
    one<{ capacity: number; notes: string | null; status: string; types: string }>(
      `SELECT capacity, notes, status,
              (SELECT string_agg(class_type_id::text, ',' ORDER BY class_type_id)
               FROM class_session_types WHERE class_session_id = s.id) AS types
       FROM class_sessions s WHERE id = $1`,
      [id],
    );
  const classesOn = async (day: string) =>
    (
      await one<{ n: number }>(
        "SELECT count(*)::int AS n FROM class_sessions WHERE starts_at::date = $1",
        [day],
      )
    ).n;

  // ----- create and edit -----------------------------------------------
  const made = await createSession(client, form(), [strength, String(metcon), strength]);
  if (!("id" in made)) throw new Error(`fixture class refused: ${made.error}`);
  check(
    made.day === MON && (await row(made.id)).types === `${strength},${metcon}`,
    "a new class comes back with its id, and a type ticked twice is saved once",
  );
  const overlap = await createSession(
    client,
    form({ start_time: "10:30", end_time: "11:30" }),
    [strength],
  );
  check(
    "field" in overlap && overlap.field === "start_time",
    "a class over another that day is refused",
  );

  const gone = await createSession(client, form({ day: TUE }), [strength, 999999999]);
  const goneEdit = await updateSession(client, Number(made.id), form(), [999999999]);
  check(
    "field" in gone &&
      gone.field === "class_type_ids" &&
      (await classesOn(TUE)) === 0 &&
      "field" in goneEdit &&
      goneEdit.field === "class_type_ids" &&
      (await row(made.id)).types === `${strength},${metcon}`,
    "a class type that no longer exists is refused on the form, and nothing is saved",
  );

  const edited = await updateSession(
    client,
    Number(made.id),
    form({ capacity: "10", notes: "Τεστ 1RM" }),
    [metcon],
  );
  const after = await row(made.id);
  check(
    "day" in edited &&
      after.capacity === 10 &&
      after.notes === "Τεστ 1RM" &&
      after.types === String(metcon),
    "an edit saves the whole form, types included",
  );

  // ----- copy, cancel and restore --------------------------------------
  const copied = await copySession(client, Number(made.id));
  const copy = "id" in copied ? await row(copied.id) : null;
  check(
    "notice" in copied &&
      copied.notice === "Αντιγράφηκε στις 17:00-18:00." &&
      copy?.capacity === 10 &&
      copy.types === String(metcon),
    "a copy lands in the next free slot with the same types and places, and says where",
  );

  await client.query("UPDATE class_sessions SET status = 'cancelled' WHERE id = $1", [
    made.id,
  ]);
  check(
    (await restoreSession(Number(made.id), client)) === undefined &&
      (await row(made.id)).status === "scheduled" &&
      (await restoreSession(0, client))?.error === "Άγνωστο μάθημα.",
    "a cancelled class comes back, and an unknown one is refused",
  );

  const nextWeek = addDays(MON, 7);
  const first = await copyLastWeek(client, nextWeek);
  const again = await copyLastWeek(client, nextWeek);
  const empty = await copyLastWeek(client, addDays(MON, -7));
  check(
    "notice" in first &&
      first.notice === "Αντιγράφηκαν μαθήματα: 2." &&
      (await classesOn(nextWeek)) === 2 &&
      "notice" in again &&
      again.notice === "Αυτή η εβδομάδα είναι ήδη ίδια με την προηγούμενη." &&
      "error" in empty,
    "copying last week fills it once, a second run adds nothing, and an empty week before is refused",
  );

  // ----- delete --------------------------------------------------------
  const member = await user("classes-booked");
  await membership(member, await plan(10, 5000), 10);
  await booked(member, Number(made.id));
  await client.query("SAVEPOINT booked_class");
  const refused = await deleteSession(Number(made.id), client);
  await client.query("ROLLBACK TO SAVEPOINT booked_class");
  check(
    refused?.error ===
      "Το μάθημα έχει κρατήσεις και δεν μπορεί να διαγραφεί. Ακύρωσέ το αντί να το διαγράψεις.",
    "a class with a booking is refused delete and told to cancel instead",
  );
  check(
    "id" in copied &&
      (await deleteSession(Number(copied.id), client)) === undefined &&
      (await classesOn(MON)) === 1,
    "a class nobody booked is deleted",
  );
});
