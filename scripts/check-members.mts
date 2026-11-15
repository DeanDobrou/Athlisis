/**
 * The admin member reads and writes in lib/members.ts, run against the real
 * database and rolled back:  npm run check:members
 */
import { check, client, newId, run } from "./check.mts";
import { membership, plan, user } from "./fixtures.mts";

const { adminMembers, createMember, getMember, patchMember } = await import(
  "@/lib/members"
);
const { addDays, todayInGym } = await import("@/lib/gym-time");

await run(async () => {
  const today = todayInGym();
  const month = await plan(null, 6000, "monthly");
  const pack = await plan(10, 5000);
  const set = (sql: string, id: number) =>
    client.query(`UPDATE users SET ${sql} WHERE id = $1`, [id]);

  const covered = await user("card-covered");
  await membership(covered, month, null, addDays(today, -5), addDays(today, 25));
  const usedUp = await user("card-used-up");
  await membership(usedUp, pack, 0, addDays(today, -40));
  const owing = await user("card-owing");
  const owed = await newId(
    `INSERT INTO memberships (user_id, plan_id, starts_on, visits_remaining, amount_cents)
     VALUES ($1, $2, $3, 10, 5000) RETURNING id`,
    [owing, pack, today],
  );
  const never = await user("card-never");
  const gone = await user("card-gone");
  await set("status = 'inactive'", gone);
  const boss = await user("card-boss");
  await set("role = 'admin'", boss);
  const quiet = await user("card-quiet");
  await set("created_at = now() - interval '30 days'", quiet);
  const quietPass = await membership(
    quiet,
    month,
    null,
    addDays(today, -20),
    addDays(today, 10),
  );
  const lastClass = await newId(
    `INSERT INTO class_sessions (starts_at, ends_at, capacity, status)
     VALUES ($1::date + time '18:00', $1::date + time '19:00', 8, 'scheduled')
     RETURNING id`,
    [addDays(today, -10)],
  );
  await client.query(
    "INSERT INTO bookings (user_id, class_session_id, membership_id) VALUES ($1, $2, $3)",
    [quiet, lastClass, quietPass],
  );

  // ----- the list and its one-line summaries ---------------------------
  const ids = async (filter: string, q = "card-") =>
    (await adminMembers(filter, q, client)).members.map((m) => Number(m.id));
  const { members } = await adminMembers("all", "card-", client);
  const of = (u: number) => members.find((m) => Number(m.id) === u);

  check(
    of(covered)?.covering?.starts_on === addDays(today, -5) &&
      of(covered)?.covering?.ends_on === addDays(today, 25) &&
      of(covered)?.covering?.visits_remaining === null &&
      of(covered)?.owed === null,
    "a covered member shows the membership covering today and when it ends",
  );
  check(
    of(usedUp)?.covering === null &&
      of(usedUp)?.last_plan?.starts_on === addDays(today, -40) &&
      of(never)?.covering === null &&
      of(never)?.owed === null &&
      of(never)?.last_plan === null,
    "a used-up pack is no coverage but still the last plan, and a member who never had one has none",
  );
  check(
    Number(of(owing)?.owed?.id) === owed &&
      of(owing)?.owed?.amount_cents === 5000 &&
      of(owing)?.owed?.starts_on === today &&
      of(owing)?.covering !== null,
    "a member who owes shows the oldest debt and since when, and is still covered on the promise",
  );
  check(
    of(quiet)?.last_visit === addDays(today, -10),
    "the summary carries the day of the last class attended",
  );

  check(
    (await ids("quiet")).join() === String(quiet) &&
      (await ids("inactive")).join() === String(gone) &&
      (await ids("admins")).join() === String(boss) &&
      members.length === 7,
    "each filter holds its own members, and all of them holds everyone",
  );
  const found = await adminMembers("inactive", "card-never", client);
  check(
    (await ids("all", "card-never")).join() === String(never) &&
      found.members.length === 0 &&
      found.counts.all === 1 &&
      found.counts.inactive === 0,
    "the search narrows the list, and the counts follow it",
  );
  // The bad email stops the insert if the role check ever lets this through.
  const badRole = await createMember(
    (key) =>
      ({ first_name: "A", last_name: "B", email: "not-an-email", role: "Admin" })[
        key
      ] ?? "",
    false,
  );
  check(
    "field" in badRole && badRole.field === "role",
    "a new member with a role that is neither member nor admin is refused",
  );
  const { counts } = await adminMembers("all", "", client);
  const sizes: boolean[] = [];
  for (const f of ["all", "quiet", "inactive", "admins"] as const) {
    sizes.push((await ids(f, "")).length === counts[f]);
  }
  check(sizes.every(Boolean), "the count on each filter matches what it lists");

  // ----- saving only what was sent -------------------------------------
  const saved = (u: number) => getMember(String(u), client);
  check(
    (await patchMember(gone, { first_name: "Renamed" }, boss, client)) ===
      undefined &&
      (await saved(gone))?.first_name === "Renamed" &&
      (await saved(gone))?.status === "inactive" &&
      (await saved(gone))?.role === "member",
    "a field not sent keeps what is stored, so an inactive member stays inactive",
  );
  await patchMember(gone, { phone: "6900000000" }, boss, client);
  await patchMember(gone, { phone: null }, boss, client);
  check(
    (await saved(gone))?.phone === null,
    "a field sent empty clears it",
  );
  check(
    (await patchMember(boss, { role: "" }, never, client))?.field === "role" &&
      (await patchMember(gone, { status: "" }, boss, client))?.field ===
        "status" &&
      (await saved(boss))?.role === "admin" &&
      (await saved(gone))?.status === "inactive",
    "a blank or unknown role or status is refused, so it never demotes an admin or reopens a member",
  );
  check(
    (await patchMember(boss, { phone: "6900000001" }, boss, client)) ===
      undefined && (await saved(boss))?.role === "admin",
    "an admin saving their own row without a role stays an admin",
  );
  const demote = await patchMember(boss, { role: "member" }, boss, client);
  const ownPassword = await patchMember(
    boss,
    { password: "Another-pass-1" },
    boss,
    client,
  );
  check(
    demote !== undefined &&
      (await saved(boss))?.role === "admin" &&
      ownPassword?.field === "password",
    "an admin cannot demote themselves, and changes their own password from the profile",
  );
  check(
    (await patchMember(0, { first_name: "X" }, boss, client))?.error ===
      "Άγνωστο μέλος.",
    "an unknown member is refused",
  );
});
