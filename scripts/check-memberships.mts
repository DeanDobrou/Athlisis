/**
 * The membership rules, run against the real database and rolled back:
 * npm run check:memberships
 */
import { check, client, newId, one, run } from "./check.mts";
import {
  book,
  booked,
  count,
  membership,
  MON,
  plan,
  session,
  THU,
  TUE,
  user,
  visitsOf,
  WED,
} from "./fixtures.mts";

const { cancelBooking, voidUnpaidMembership } = await import(
  "@/lib/bookings"
);
const {
  currentMemberships,
  findOverlap,
  getMembershipDetail,
  hasCoverageToday,
  memberHistory,
  memberMemberships,
  membershipPage,
  visitsAfterEdit,
  patchMembership,
  PAYMENT_WHERE,
  postMembership,
  updateMembership,
} = await import("@/lib/memberships");
const { addDays, formatDate, todayInGym } = await import("@/lib/gym-time");
const { membershipState } = await import("@/lib/rules");
const { listRenewals } = await import("@/lib/dashboard");

await run(async () => {
  const pack1 = await plan(1, 1000);
  const pack3 = await plan(3, 3000);
  const pack5 = await plan(5, 3000);
  const pack12 = await plan(12, 6000);
  const month12 = await plan(12, 6000, "monthly");
  const unlimited = await plan(null, 6000, "monthly");
  const free = await plan(null, 0);

  /** A member with a used-up pack who books `day` on a promise: an unpaid 12-pack, 11 left. */
  const promise = async (tag: string, day: string) => {
    const u = await user(tag);
    await membership(u, pack12, 0);
    return { u, ...(await booked(u, await session(day))) };
  };
  const gone = async (m: number) =>
    (await count("FROM memberships WHERE id = $1", [m])) === 0 &&
    (await count("FROM bookings WHERE membership_id = $1", [m])) === 0;

  // ----- deleting an unpaid membership ---------------------------------
  {
    const ahead = await promise("void-ahead", THU);
    check(
      (await voidUnpaidMembership(client, ahead.membershipId)).ok &&
        (await gone(ahead.membershipId)),
      "a promise for a class still to come is deleted with its booking",
    );

    const past = await promise("void-past", "2020-03-04");
    const refused = await voidUnpaidMembership(client, past.membershipId);
    check(
      !refused.ok &&
        refused.error.includes("(04/03)") &&
        refused.error.includes("60,00") &&
        (await count("FROM bookings WHERE membership_id = $1", [past.membershipId])) === 1,
      "one whose class has started is refused with the class date and the debt, even with no check-in",
    );

    const skipped = await promise("void-skipped", "2020-03-04");
    await cancelBooking(client, skipped.bookingId);
    check(
      (await voidUnpaidMembership(client, skipped.membershipId)).ok &&
        (await gone(skipped.membershipId)),
      "a booking cancelled before a past class does not block it, and is deleted with it",
    );

    const early = await promise("void-checked-in", THU);
    await client.query("UPDATE bookings SET status = 'checked_in' WHERE id = $1", [
      early.bookingId,
    ]);
    check(
      !(await voidUnpaidMembership(client, early.membershipId)).ok,
      "a check-in before the class starts is refused too",
    );

    const paid = await voidUnpaidMembership(
      client,
      await membership(await user("void-paid"), pack12, 0),
    );
    check(
      !paid.ok && paid.error.includes("εισπράχθηκαν"),
      "a paid membership is refused",
    );
  }

  // ----- the state staff read ------------------------------------------
  {
    const u = await user("state");
    const stateOf = async (m: number) =>
      (
        await one<{ state: string }>(
          `SELECT ${membershipState()} AS state FROM memberships m WHERE m.id = $1`,
          [m],
        )
      ).state;
    check(
      (await stateOf(await membership(u, pack5, 0, "2020-01-01"))) === "completed",
      "a paid pack with no visits left reads completed",
    );
    check(
      (await stateOf(await membership(u, pack5, 2, "2020-01-01"))) === "active",
      "one with visits left reads active",
    );
    check(
      (await stateOf(await membership(u, month12, 0, "2020-01-01", "2031-12-31"))) === "active",
      "a month not yet over reads active, even with no visits left",
    );
    check(
      (await stateOf(await membership(u, unlimited, null, "2020-01-01"))) === "active",
      "a pass with no end and no count reads active",
    );
    const owed = await promise("state-owed", MON);
    await client.query("UPDATE memberships SET visits_remaining = 0 WHERE id = $1", [
      owed.membershipId,
    ]);
    check(
      (await stateOf(owed.membershipId)) === "unpaid",
      "an unpaid pack with no visits left still reads unpaid",
    );

    const today = todayInGym();
    const paidOn = async (m: number, day: string) => {
      await client.query("UPDATE memberships SET paid_on = $2 WHERE id = $1", [m, day]);
      return stateOf(m);
    };
    const running = await membership(u, unlimited, null, addDays(today, -10), addDays(today, 20));
    check(
      (await paidOn(running, addDays(today, 20))) === "scheduled" &&
        (await paidOn(running, today)) === "active",
      "a running month paid on a later day reads scheduled, and active from that day",
    );
    const over = await membership(u, unlimited, null, addDays(today, -40), addDays(today, -10));
    check(
      (await paidOn(over, addDays(today, 5))) === "scheduled",
      "a month that ended before its pay date still reads scheduled",
    );
    check(
      (await stateOf(await membership(u, unlimited, null, addDays(today, 7)))) === "upcoming",
      "a paid one that has not begun reads upcoming",
    );
  }

  // ----- the visits kept when a membership is edited -------------------
  {
    const p = await promise("switch", MON);
    const after = (planId: number, typed: number | null | undefined) =>
      visitsAfterEdit(client, p.membershipId, planId, typed);
    const gives = async (
      planId: number,
      typed: number | null | undefined,
      want: number | null,
    ) => {
      const r = await after(planId, typed);
      return r.ok && r.visits === want;
    };

    check(
      await gives(pack5, undefined, 4),
      "a new plan with the field left as shown: its count less the booking already on it",
    );
    check(await gives(pack5, null, 4), "the same when staff clear the field");
    check(await gives(pack5, 2, 2), "a number staff typed wins");
    check(await gives(unlimited, undefined, null), "an unlimited plan has no count");
    check(
      await gives(pack12, undefined, 11),
      "the same plan with the field left as shown keeps the stored count",
    );
    check(await gives(pack12, null, 12), "and clearing it gives the plan's count");

    const more = async (day: string) =>
      newId(
        `INSERT INTO bookings (user_id, class_session_id, membership_id)
         VALUES ($1, $2, $3) RETURNING id`,
        [p.u, await session(day), p.membershipId],
      );
    await more(TUE);
    const third = await more(WED);
    const tooFew = await after(pack1, null);
    check(
      !tooFew.ok &&
        tooFew.error.includes("3 κρατήσεις") &&
        tooFew.error.includes("τουλάχιστον 3"),
      "a plan with fewer visits than the bookings on it is refused",
    );
    check(await gives(pack3, null, 0), "one with exactly enough leaves none");
    await cancelBooking(client, third);
    check(await gives(pack3, null, 1), "a cancelled booking does not count");
  }
  {
    const u = await user("switch-race");
    const m = await membership(u, pack12, 12);
    await booked(u, await session(MON));
    // The form loads now, showing 11; the member then books from the phone.
    await booked(u, await session(TUE));
    const kept = await visitsAfterEdit(client, m, pack12, undefined);
    check(
      kept.ok && kept.visits === 10,
      "a booking made while the form was open stays spent when staff save it untouched",
    );
    const pack10 = await plan(10, 5000);
    const moved = await visitsAfterEdit(client, m, pack10, undefined);
    check(
      moved.ok && moved.visits === 8,
      "and a switch counts it too",
    );

    const form: Record<string, string> = {
      user_id: String(u),
      plan_id: String(pack12),
      status: "active",
      starts_on: "2031-01-01",
      amount: "50",
      method: "cash",
      paid_on: "2031-01-01",
      visits_remaining: "11",
      visits_shown: "11",
    };
    const saved = await updateMembership(client, m, (k) => form[k] ?? "", u);
    check(
      !("error" in saved) && (await visitsOf(m)) === 10,
      "saving the edit form with the field untouched keeps the visits the database has",
    );
  }

  // ----- the phone's Συνδρομή sheet ------------------------------------
  {
    const staff = await user("sheet-staff");
    const p = await promise("sheet", THU);
    const detail = () => getMembershipDetail(p.membershipId, client);
    const patch = (body: Record<string, unknown>) =>
      patchMembership(client, p.membershipId, body, staff);
    const today = todayInGym();

    const opened = await detail();
    check(
      opened?.state === "unpaid" &&
        opened.plan_visits === 12 &&
        opened.visits_remaining === 11 &&
        opened.bookings_held === 1 &&
        opened.first_booking?.day === THU &&
        opened.first_booking.start_time === "18:00" &&
        opened.recorded_by === null,
      "the sheet shows an unpaid membership with the class that opened it",
    );
    const quiet = await getMembershipDetail(
      await membership(await user("sheet-quiet"), pack5, 5),
      client,
    );
    check(
      quiet?.bookings_held === 0 && quiet.first_booking === null,
      "and one with no bookings has no first class",
    );

    const switched = await patch({ plan_id: String(pack5) });
    const five = await detail();
    check(
      !("error" in switched) &&
        five?.plan_id === String(pack5) &&
        five.amount_cents === 3000 &&
        five.visits_remaining === 4 &&
        five.paid_on === null,
      "switching plan takes its price and its visits less the booking, and leaves it unpaid",
    );
    await patch({ plan_id: String(pack12), amount: "55" });
    check(
      (await detail())?.amount_cents === 5500,
      "an amount sent with the plan wins over its price",
    );

    const collected = await patch({ paid: true, method: "pos_terminal" });
    const paid = await detail();
    check(
      !("error" in collected) &&
        paid?.paid_on === today &&
        paid.method === "pos_terminal" &&
        paid.recorded_by === String(staff) &&
        paid.recorded_by_name === "Check sheet-staff" &&
        paid.amount_cents === 5500 &&
        paid.visits_remaining === 11,
      "paid true collects today, by the admin, with the method sent",
    );
    const twice = await patch({ paid: true });
    check(
      "error" in twice &&
        !twice.field &&
        twice.error.includes(formatDate(today)) &&
        (await detail())?.paid_on === today,
      "collecting it again is refused with the day it was paid",
    );

    await patch({ status: "inactive" });
    const kept = await detail();
    check(
      kept?.status === "inactive" &&
        kept.paid_on === today &&
        kept.method === "pos_terminal" &&
        kept.amount_cents === 5500 &&
        kept.visits_remaining === 11 &&
        kept.recorded_by === String(staff),
      "a field not sent keeps what is stored",
    );

    await patch({ status: "active", paid: false });
    const undone = await detail();
    check(
      undone?.state === "unpaid" &&
        undone.paid_on === null &&
        undone.recorded_by === null,
      "paid false undoes the collection",
    );

    const later = addDays(today, 10);
    await patch({ paid_on: later });
    const due = await detail();
    check(
      due?.state === "scheduled" &&
        due.paid_on === later &&
        due.recorded_by === String(staff),
      "paid_on sets a later pay date, which reads scheduled",
    );
    const other = await user("sheet-other");
    const early = await patchMembership(client, p.membershipId, { paid: true }, other);
    const got = await detail();
    check(
      !("error" in early) &&
        got?.paid_on === today &&
        got.recorded_by === String(other),
      "paid true over a later pay date collects today, by whoever collected",
    );
    const both = await patch({ paid: false, paid_on: later });
    const notText = await patch({ paid_on: 5 });
    check(
      "error" in both &&
        both.field === "paid_on" &&
        "error" in notText &&
        notText.field === "paid_on" &&
        (await detail())?.paid_on === today,
      "paid sent with paid_on, or a paid_on that is not text, is refused",
    );
    await patch({ paid: false });

    const badPaid = await patch({ paid: "yes" });
    const badAmount = await patch({ amount: true });
    const asNumber = await patch({ amount: 55 });
    check(
      "error" in badPaid &&
        badPaid.field === "paid" &&
        "error" in badAmount &&
        badAmount.field === "amount" &&
        !("error" in asNumber) &&
        (await detail())?.amount_cents === 5500,
      "a paid that is not true or false, or an amount that is neither text nor a number, is refused under its field",
    );
    const missing = await patchMembership(client, 0, { paid: true }, staff);
    check(
      "error" in missing && !missing.field,
      "an unknown membership is refused",
    );

    const granted = await patch({ plan_id: String(free) });
    const pass = await detail();
    check(
      !("error" in granted) &&
        pass?.amount_cents === 0 &&
        pass.paid_on === today &&
        pass.state === "upcoming" &&
        pass.visits_remaining === null &&
        pass.recorded_by === String(staff),
      "switching an unpaid one to a free plan needs no pay date and saves it as paid today",
    );
  }

  // ----- a booking's membership is its member's (migration 002) --------
  {
    const owner = await user("reassign-owner");
    const used = await membership(owner, pack3, 3);
    await booked(owner, await session(MON));
    const other = await user("reassign");
    const reassign = (m: number) =>
      client.query("UPDATE memberships SET user_id = $1 WHERE id = $2", [other, m]);
    await client.query("SAVEPOINT reassign");
    const refusedBy = await reassign(used).then(
      () => "",
      (err: { constraint?: string }) => err.constraint ?? "",
    );
    await client.query("ROLLBACK TO SAVEPOINT reassign");
    check(
      refusedBy === "bookings_membership_belongs_to_member",
      "a membership with bookings cannot move to another member",
    );
    const spare = await membership(owner, pack3, 3);
    check(
      (await reassign(spare)).rowCount === 1,
      "one with no bookings still can, to fix picking the wrong member",
    );
  }

  // ----- two periods may not overlap -----------------------------------
  {
    const u = await user("overlap");
    const sep = await membership(u, month12, 12, "2031-09-08", "2031-10-08");
    const clashes = async (
      start: string,
      p = month12,
      exclude: number | null = null,
    ) => Boolean(await findOverlap(client, u, p, start, exclude));

    check(await clashes("2031-09-09"), "a month starting inside another month is refused");
    check(await clashes("2031-08-20"), "and so is one running into it");
    check(!(await clashes("2031-10-08")), "a renewal may start on the day the last one ends");
    check(!(await clashes("2031-09-09", month12, sep)), "a row being edited is not in its own way");
    check(!(await clashes("2031-09-09", pack5)), "a visit pack may sit beside a month");

    await client.query("UPDATE memberships SET visits_remaining = 0 WHERE id = $1", [sep]);
    check(!(await clashes("2031-09-20")), "a month with no visits left does not block the next");
    await client.query(
      "UPDATE memberships SET visits_remaining = 12, status = 'inactive' WHERE id = $1",
      [sep],
    );
    check(!(await clashes("2031-09-09")), "nor does an inactive month");

    const friend = await user("overlap-pass");
    await membership(friend, free, null, "2031-09-09");
    check(
      Boolean(await findOverlap(client, friend, free, "2031-09-01")),
      "a second unlimited pass is refused",
    );

    const ahead = await user("overlap-ahead");
    await membership(ahead, month12, 12, "2031-03-10", "2031-04-10");
    const early = await book(ahead, await session(MON));
    check(
      !early.ok && early.error.includes("επικαλυπτόταν"),
      "booking before a later month starts does not create an overlapping one",
    );
  }

  // ----- a member's own memberships on the phone ----------------------
  {
    const u = await user("own-memberships");
    const upcoming = await membership(u, unlimited, null, "2031-03-01", "2031-04-01");
    const emptyMonth = await membership(u, month12, 0, "2020-01-01", "2031-12-31");
    const usedUp = await membership(u, pack5, 0, "2020-01-01");
    const ended = await membership(u, month12, 3, "2020-01-01", "2020-02-01");
    const forever = await membership(u, unlimited, null, "2020-01-01");
    const owed = await newId(
      `INSERT INTO memberships
         (user_id, plan_id, starts_on, ends_on, visits_remaining, amount_cents)
       VALUES ($1, $2, '2020-01-01', '2020-02-01', 0, 6000) RETURNING id`,
      [u, month12],
    );
    const dueLater = await membership(u, month12, 3, "2020-01-01", "2020-02-01");
    await client.query("UPDATE memberships SET paid_on = current_date + 5 WHERE id = $1", [
      dueLater,
    ]);
    await membership(await user("own-memberships-other"), pack5, 5, "2020-01-01");

    const mine = await memberMemberships(u, client);
    const has = (id: number) => mine.find((m) => Number(m.id) === id);
    check(
      Boolean(has(upcoming)) && Boolean(has(emptyMonth)),
      "a member sees a period not yet over, even with no visits left",
    );
    check(Boolean(has(forever)), "and a pass with no end and no visit count");
    check(
      !has(usedUp) && !has(ended),
      "but not a used-up pack or a period that has ended",
    );
    check(
      has(owed)?.owed_cents === 6000 && has(owed)?.state === "unpaid",
      "an unpaid one stays, with what is owed, even after it ended",
    );
    check(
      has(dueLater)?.state === "scheduled",
      "one paid on a later day stays until then, even after it ended",
    );
    check(
      mine.length === 5 && has(upcoming)?.owed_cents === null,
      "a paid one owes nothing, and another member's never shows",
    );

    const past = await memberHistory(u, null, client);
    const ids = past?.memberships.map((m) => Number(m.id)) ?? [];
    check(
      ids.length === 2 && ids.includes(usedUp) && ids.includes(ended),
      "history holds exactly the paid ones the phone's list leaves out",
    );
    check(
      past?.next === null && ids[0] === ended,
      "newest first, ties by the later one, with no page after the last",
    );
    const first = await memberHistory(u, null, client, 1);
    const second = first?.next ? await memberHistory(u, first.next, client, 1) : null;
    check(
      Number(first?.memberships[0]?.id) === ended &&
        Number(second?.memberships[0]?.id) === usedUp &&
        second?.next === null,
      "history pages on, one cursor at a time",
    );
    check(
      (await memberHistory(u, "not-a-cursor", client)) === null,
      "a made-up cursor is refused",
    );
  }

  // ----- the phone's Συνδρομές, and coverage today ---------------------
  {
    const today = todayInGym();
    const month = await plan(null, 6000, "monthly");
    const pack = await plan(10, 7000);
    const owing = await user("w9-owing");
    const unpaid = await newId(
      `INSERT INTO memberships (user_id, plan_id, starts_on, ends_on, amount_cents)
       VALUES ($1, $2, $3, $4, 6000) RETURNING id`,
      [owing, month, today, addDays(today, 30)],
    );
    const ending = await user("w9-ending");
    const endingSoon = await membership(
      ending,
      month,
      null,
      addDays(today, -27),
      addDays(today, 3),
    );
    const lapsed = await user("w9-lapsed");
    await membership(lapsed, month, null, addDays(today, -70), addDays(today, -40));
    const usedUp = await user("w9-used-up");
    await membership(usedUp, pack, 0, addDays(today, -20));
    const paysLater = await membership(
      await user("w9-pays-later"),
      month,
      null,
      addDays(today, -5),
      addDays(today, 25),
    );
    await client.query("UPDATE memberships SET paid_on = $2 WHERE id = $1", [
      paysLater,
      addDays(today, 25),
    ]);

    // The search keeps to the ones this check made.
    const page = (q: string, before: string | null = null, limit = 50) =>
      membershipPage(q, before, client, limit);
    const all = (await page("w9-"))?.memberships ?? [];
    const current = await currentMemberships("w9-", client);
    const where = (test: (m: (typeof current)[number]) => boolean) =>
      current.filter(test).map((m) => Number(m.id)).join();
    check(
      where((m) => m.state === "unpaid") === String(unpaid),
      "what is owed is among the current ones",
    );
    check(
      where((m) => m.ending !== null) === String(endingSoon),
      "ending marks a month about to end, not one that ran out long ago",
    );
    const renewals = (await listRenewals(client)).map((r) => r.id);
    check(
      current.every((m) =>
        m.ending === null ? !renewals.includes(m.id) : renewals[m.ending] === m.id,
      ),
      "ending is the place in the renewals list, so the phone shows the web's order",
    );
    check(
      where((m) => m.state === "active" || m.state === "scheduled") ===
        `${paysLater},${endingSoon}`,
      "the running months are current, one paid at its end included",
    );
    check(
      all.length === 5 && current.length === 3,
      "current leaves out what is over, and all holds every one",
    );
    const first = await page("w9-", null, 2);
    const second = await page("w9-", first?.next ?? "", 2);
    const third = await page("w9-", second?.next ?? "", 2);
    check(
      [first, second, third].map((p) => p?.memberships.length).join() === "2,2,1" &&
        third?.next === null &&
        new Set([first, second, third].flatMap((p) => p?.memberships.map((m) => m.id) ?? []))
          .size === 5,
      "all pages on by cursor, each membership once, and the last page says so",
    );
    check(
      (await page("w9-", "not-a-cursor")) === null,
      "a made-up cursor is refused",
    );
    check(
      (await page("w9-owing"))?.memberships.length === 1 &&
        (await currentMemberships("w9-lapsed", client)).length === 0,
      "the search runs on the server, over the whole history",
    );

    check(
      (await hasCoverageToday(ending, client)) &&
        (await hasCoverageToday(owing, client)) &&
        !(await hasCoverageToday(usedUp, client)),
      "coverage today needs a visit left: a used-up pack is none, an unpaid month still is",
    );

    const fresh = await user("w9-fresh");
    const form = {
      user_id: String(fresh),
      plan_id: String(month),
      status: "active",
      starts_on: today,
      amount: "60",
      method: "cash",
    };
    const made = await postMembership(client, { ...form, paid: true }, owing);
    const saved =
      "id" in made
        ? await one<{ paid_on: string; recorded_by: string }>(
            `SELECT to_char(paid_on, 'YYYY-MM-DD') AS paid_on, recorded_by
             FROM memberships WHERE id = $1`,
            [made.id],
          )
        : null;
    check(
      saved?.paid_on === today && Number(saved?.recorded_by) === owing,
      "one sent paid is collected today, by whoever sent it",
    );
    const due = await postMembership(
      client,
      { ...form, user_id: String(await user("post-later")), paid_on: addDays(today, 30) },
      owing,
    );
    const dueRow = "id" in due ? await getMembershipDetail(Number(due.id), client) : null;
    check(
      dueRow?.paid_on === addDays(today, 30) && dueRow.state === "scheduled",
      "one sent with a later paid_on is scheduled for that day",
    );
    const clash = await postMembership(
      client,
      { ...form, starts_on: addDays(today, 5) },
      owing,
    );
    const odd = await postMembership(client, { ...form, paid: "yes" }, owing);
    check(
      "field" in clash &&
        clash.field === "starts_on" &&
        "field" in odd &&
        odd.field === "paid",
      "an overlapping one is refused on the start date, and a paid that is not true or false is refused",
    );
  }

  // ----- the grid's payment filter --------------------------------------
  {
    const u = await user("pay-filter");
    const today = todayInGym();
    const shapes: [string, number, string | null][] = [
      ["unpaid", 6000, null],
      ["free", 0, "2020-01-01"],
      ["later", 6000, addDays(today, 10)],
      ["paid", 6000, today],
    ];
    const made = new Map<string, number>();
    for (const [key, cents, paidOn] of shapes) {
      made.set(
        key,
        await newId(
          `INSERT INTO memberships (user_id, plan_id, starts_on, amount_cents, paid_on)
           VALUES ($1, $2, '2031-01-01', $3, $4) RETURNING id`,
          [u, unlimited, cents, paidOn],
        ),
      );
    }
    for (const [key, where] of Object.entries(PAYMENT_WHERE)) {
      const { rows } = await client.query<{ id: string }>(
        `SELECT m.id FROM memberships m WHERE m.user_id = $1 AND ${where}`,
        [u],
      );
      check(
        rows.length === 1 && Number(rows[0].id) === made.get(key),
        `the payment filter ${key} picks only that membership`,
      );
    }
  }
});
