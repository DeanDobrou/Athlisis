/**
 * The WOD writes in lib/wods.ts and what members see of them, run against the
 * real database and rolled back:  npm run check:wods
 */
import { check, client, newId, one, run } from "./check.mts";
import { MON, user, WED } from "./fixtures.mts";

const { createWod, deleteWod, getWod, listSpareWods, memberWods, publishWod, updateWod, wodDays } =
  await import("@/lib/wods");
const { copyLastWeek, listSessionsForWeek, memberSchedule } = await import(
  "@/lib/class-sessions"
);
const { addDays } = await import("@/lib/gym-time");
const { timeCap, wodBody, wodName } = await import("@/lib/wod-text");

await run(async () => {
  const admin = await user("wods-admin");
  const classAt = (day: string, hour: number) =>
    newId(
      `INSERT INTO class_sessions (starts_at, ends_at, capacity)
       VALUES ($1::date + make_time($2, 0, 0), $1::date + make_time($2 + 1, 0, 0), 8)
       RETURNING id`,
      [day, hour],
    );
  const form =
    (over: Record<string, string> = {}) =>
    (key: string) =>
      ({ title: "", description: "21-15-9", time_cap_minutes: "", status: "draft", ...over })[
        key
      ] ?? "";
  const wodOf = async (id: number) =>
    (
      await one<{ w: string | null }>(
        "SELECT wod_id AS w FROM class_sessions WHERE id = $1",
        [id],
      )
    ).w;
  const wodCount = async () =>
    (await one<{ n: number }>("SELECT count(*)::int AS n FROM wods")).n;
  const made = async (...args: Parameters<typeof createWod>) => {
    const r = await createWod(...args);
    if (!("id" in r)) throw new Error(`fixture WOD refused: ${r.error}`);
    return r.id;
  };

  // ----- a Wednesday: three classes share, one differs, one changes later --
  const [at17, at18, at19, at20] = [
    await classAt(WED, 17),
    await classAt(WED, 18),
    await classAt(WED, 19),
    await classAt(WED, 20),
  ];
  const a = await made(client, admin, form({ title: "A", status: "published" }), [
    String(at17),
    String(at18),
    String(at20),
    String(at20),
  ]);
  const b = await made(client, admin, form({ title: "B" }), [String(at19)]);
  check(
    (await wodOf(at17)) === a &&
      (await wodOf(at18)) === a &&
      (await wodOf(at19)) === b &&
      (await wodOf(at20)) === a,
    "classes share one WOD while another the same day has its own",
  );

  const c = await made(client, admin, form({ title: "C", description: "πιο πολλά πόδια" }), [
    String(at20),
  ]);
  check(
    (await wodOf(at20)) === c &&
      (await wodOf(at17)) === a &&
      (await wodOf(at18)) === a &&
      (await getWod(a, client))?.description === "21-15-9",
    "a WOD for one class leaves the shared one and its other classes alone",
  );

  // ----- edit ----------------------------------------------------------
  const monday = await classAt(MON, 17);
  const nextWeek = await classAt(addDays(WED, 7), 17);
  await client.query("UPDATE class_sessions SET wod_id = $1 WHERE id = $2", [a, nextWeek]);
  const shown = [monday, at17, at18, at19, at20].map(String);
  const saved = await updateWod(
    client,
    Number(a),
    form({ title: "A2", time_cap_minutes: "12,5", status: "published" }),
    [String(at17), String(monday)],
    shown,
  );
  const edited = await getWod(a, client);
  check(
    saved === undefined && edited?.title === "A2" && edited.time_cap_seconds === 750,
    "an edit saves the text and a time cap with half a minute",
  );
  check(
    (await wodOf(at17)) === a &&
      (await wodOf(monday)) === a &&
      (await wodOf(at18)) === null &&
      (await wodOf(at19)) === b &&
      (await wodOf(at20)) === c,
    "ticking a class gives it the WOD, unticking takes it off, and a class on another WOD keeps it",
  );
  check(
    (await wodOf(nextWeek)) === a &&
      (await wodDays(a, client)).join() === [MON, WED, addDays(WED, 7)].join(),
    "a class the form did not list keeps the WOD",
  );

  // ----- refusals ------------------------------------------------------
  const before = await wodCount();
  const field = async (get: ReturnType<typeof form>, classes: string[] = []) => {
    const r = await createWod(client, admin, get, classes);
    return "field" in r ? r.field : null;
  };
  check(
    (await field(form({ description: "  \n " }))) === "description" &&
      (await field(form({ title: "x".repeat(151) }))) === "title" &&
      (await field(form({ time_cap_minutes: "0" }))) === "time_cap_minutes" &&
      (await field(form({ time_cap_minutes: "δώδεκα" }))) === "time_cap_minutes",
    "an empty workout, a long title and a time cap that is not minutes are refused under their field",
  );
  const goneEdit = await updateWod(client, Number(a), form(), ["999999999"], shown);
  check(
    (await field(form(), [String(at18), "999999999"])) === "class_ids" &&
      goneEdit?.field === "class_ids" &&
      (await wodCount()) === before &&
      (await wodOf(at18)) === null &&
      (await wodOf(at17)) === a,
    "a class that no longer exists is refused on the form, and nothing is saved",
  );
  check(
    (await updateWod(client, 999999999, form(), [], []))?.error === "Άγνωστο WOD.",
    "an unknown WOD is refused",
  );

  // ----- what members see ----------------------------------------------
  const seen = async () => {
    const classes = await memberSchedule(admin, WED, client);
    return {
      wodId: (id: number) => classes.find((x) => Number(x.id) === id)?.wod_id,
      wods: await memberWods(WED, client),
    };
  };
  const draft = await seen();
  check(
    draft.wodId(at17) === a &&
      draft.wodId(at20) === null &&
      draft.wods.filter((w) => w.id === a).length === 1 &&
      !draft.wods.some((w) => w.id === c || w.id === b),
    "members get a published WOD once however many classes do it, and nothing of a draft",
  );
  const publishedAt = async () =>
    (
      await one<{ t: string }>("SELECT published_at::text AS t FROM wods WHERE id = $1", [c])
    ).t;
  await publishWod(Number(c), true, client);
  await client.query("UPDATE wods SET published_at = '2031-01-01' WHERE id = $1", [c]);
  const first = await publishedAt();
  await publishWod(Number(c), true, client);
  const shownNow = await seen();
  check(
    (await publishedAt()) === first &&
      shownNow.wodId(at20) === c &&
      shownNow.wods.some((w) => w.id === c),
    "publishing shows it, and publishing again keeps the first time",
  );
  await publishWod(Number(c), false, client);
  check((await seen()).wodId(at20) === null, "taking it back to a draft hides it again");
  const staff = (await listSessionsForWeek(MON, client)).find((x) => Number(x.id) === at20);
  check(
    staff?.wod?.id === c && staff.wod.published === false,
    "staff see the draft on the class, marked as one",
  );

  // ----- copy and delete -----------------------------------------------
  await copyLastWeek(client, addDays(MON, 14));
  const copied = await listSessionsForWeek(addDays(MON, 14), client);
  check(
    copied.length === 1 && copied[0].wod === null,
    "a copied class starts without a WOD",
  );

  await client.query("SAVEPOINT used");
  const used = await deleteWod(Number(b), client);
  await client.query("ROLLBACK TO SAVEPOINT used");
  const spareBefore = (await listSpareWods(client)).some((w) => w.id === b);
  await updateWod(client, Number(b), form({ title: "B" }), [], shown);
  const spareAfter = (await listSpareWods(client)).some((w) => w.id === b);
  check(
    used !== undefined &&
      !spareBefore &&
      spareAfter &&
      (await deleteWod(Number(b), client)) === undefined &&
      (await getWod(b, client)) === null,
    "a WOD a class does is refused delete; off every class it is listed as spare and can go",
  );

  check(
    wodName({ title: null, description: "\n5 rounds\n10 burpees" }) === "5 rounds" &&
      wodBody({ title: null, description: "\n5 rounds\n10 burpees" }) === "10 burpees" &&
      wodBody({ title: "A", description: "5 rounds" }) === "5 rounds" &&
      timeCap(720) === "12′" &&
      timeCap(750) === "12:30",
    "a WOD without a title goes by its first line, shown once, and a time cap reads as minutes",
  );
});
