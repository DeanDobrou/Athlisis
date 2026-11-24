/**
 * The booking rules in lib/bookings.ts, run against the real database and
 * rolled back:  npm run check:bookings
 *
 * The membership rules are in check-memberships.mts.
 */
import { check, client, newId, one, run } from "./check.mts";
import {
  book,
  booked,
  bookingRow,
  count,
  FRI,
  membership,
  MON,
  plan,
  session,
  statusOf,
  THU,
  TUE,
  user,
  visitsOf,
  WED,
} from "./fixtures.mts";

const {
  bookingCandidates,
  bookMember,
  cancelBooking,
  cancelOwnBooking,
  cancelSession,
  cancelStaffBooking,
  checkInBooking,
  checkInByMember,
  MEMBER_CANCEL_CUTOFF_MINUTES,
  MEMBER_CHECK_IN_OPENS_MINUTES,
  moveBooking,
  moveTargets,
  saveSessionCheckIns,
  undoCheckIn,
} = await import("@/lib/bookings");
const { listWeekBookings, memberSchedule, overlappingSession } = await import(
  "@/lib/class-sessions"
);

await run(async () => {
  const pack3 = await plan(3, 3000);
  const pack5 = await plan(5, 3000);
  const pack12 = await plan(12, 6000);
  const month12 = await plan(12, 6000, "monthly");
  const unlimited = await plan(null, 6000, "monthly");
  const free = await plan(null, 0);
  /** A paid unlimited March: the plain "this member is covered" fixture. */
  const unlimitedMarch = (u: number) =>
    membership(u, unlimited, null, "2031-03-01", "2031-04-01");

  // ----- who pays ------------------------------------------------------
  {
    const u = await user("never");
    const r = await book(u, await session(MON));
    check(
      !r.ok && r.error.includes("δεν είχε ποτέ"),
      "never held a membership: refused, staff set up the first",
    );
  }
  {
    const u = await user("both");
    const march = await unlimitedMarch(u);
    await membership(u, pack12, 10);
    const r = await book(u, await session(MON));
    check(
      r.ok && Number(r.membershipId) === march,
      "an unlimited membership pays before a pack",
    );
  }

  const packUser = await user("pack");
  const pack = await membership(packUser, pack3, 3);
  const monSession = await session(MON);
  const first = await booked(packUser, monSession);
  check(
    first.membershipId === pack && (await visitsOf(pack)) === 2,
    "a pack pays when nothing unlimited covers, and the booking spends one visit",
  );

  // ----- one place, one class a day ------------------------------------
  {
    const s = await session(TUE);
    await booked(packUser, s);
    const again = await book(packUser, s);
    check(
      !again.ok && again.error.includes("σε αυτό το μάθημα"),
      "the same class twice: refused",
    );
    const sameDay = await book(packUser, await session(TUE));
    check(
      !sameDay.ok && sameDay.error.includes("εκείνη την ημέρα"),
      "a second class the same day: refused",
    );
  }
  {
    const s = await session(WED, 1);
    const a = await user("cap-a");
    const b = await user("cap-b");
    await unlimitedMarch(a);
    await unlimitedMarch(b);
    await booked(a, s);
    const refused = await book(b, s);
    check(
      !refused.ok && refused.error.includes("γεμάτο"),
      "a full class refuses the next member",
    );
  }

  // ----- cancelling ----------------------------------------------------
  {
    const before = Number(await visitsOf(pack));
    const cancelled = await cancelBooking(client, first.bookingId);
    check(
      cancelled.ok &&
        cancelled.unpaidLeftCents === null &&
        (await visitsOf(pack)) === before + 1,
      "cancelling returns the visit to the pack that paid, and reports nothing on a paid one",
    );
    const rebook = await book(packUser, monSession);
    check(
      rebook.ok && Number(rebook.bookingId) === first.bookingId,
      "rebooking a cancelled class reuses the same row",
    );
  }

  // ----- the promise to pay --------------------------------------------
  {
    const u = await user("promise");
    await membership(u, pack12, 0);
    const r = await booked(u, await session(THU));
    const made = await one<{
      paid_on: string | null;
      amount_cents: number;
      starts_on: string;
      plan_id: string;
      visits_remaining: number;
    }>(
      `SELECT paid_on, amount_cents, to_char(starts_on, 'YYYY-MM-DD') AS starts_on,
              plan_id, visits_remaining
       FROM memberships WHERE id = $1`,
      [r.membershipId],
    );
    check(
      r.createdMembership &&
        made.paid_on === null &&
        made.amount_cents === 6000 &&
        Number(made.plan_id) === pack12 &&
        made.starts_on === THU &&
        made.visits_remaining === 11,
      "no coverage: the booking creates the next membership, unpaid, priced from the plan last held, starting on the class day, one visit spent",
    );

    const gated = await book(u, await session(FRI));
    check(
      !gated.ok && gated.error.includes("χρωστάει"),
      "a member who owes cannot book again",
    );

    await client.query("UPDATE memberships SET paid_on = '2031-03-31' WHERE id = $1", [
      r.membershipId,
    ]);
    check(
      (await book(u, await session(FRI))).ok,
      "but can once that membership has a later pay date",
    );
  }
  {
    const u = await user("free");
    const pass = await membership(u, free, null);
    await client.query(
      "UPDATE memberships SET status = 'inactive' WHERE id = $1",
      [pass],
    );
    const r = await book(u, await session(MON));
    check(
      !r.ok &&
        r.error.includes("δωρεάν") &&
        (await count("FROM memberships WHERE user_id = $1", [u])) === 1,
      "a revoked free pass is not recreated by booking",
    );
  }
  {
    const u = await user("paid-then-owed");
    const paid = await membership(u, month12, 5, "2031-09-08", "2031-10-08");
    const past = await booked(u, await session("2031-10-09"));
    const inside = await book(u, await session("2031-10-06"));
    check(
      past.createdMembership &&
        inside.ok &&
        Number(inside.membershipId) === paid &&
        (await visitsOf(paid)) === 4,
      "a day past the paid month makes a promise; a day inside it still books on the paid month",
    );
  }
  {
    const u = await user("cancel-last-promise");
    await membership(u, pack12, 0);
    const promised = await booked(u, await session(MON));
    const second = await newId(
      `INSERT INTO bookings (user_id, class_session_id, membership_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [u, await session(TUE), promised.membershipId],
    );
    const oneOfTwo = await cancelBooking(client, promised.bookingId);
    check(
      oneOfTwo.ok && oneOfTwo.unpaidLeftCents === null,
      "cancelling one of two bookings on a promise reports nothing",
    );
    const last = await cancelBooking(client, second);
    check(
      last.ok &&
        last.unpaidLeftCents === 6000 &&
        Number(last.membershipId) === promised.membershipId &&
        (await count("FROM memberships WHERE id = $1", [promised.membershipId])) === 1,
      "cancelling the last one reports the unpaid membership left behind, and leaves it for staff",
    );
  }

  // ----- moving --------------------------------------------------------
  {
    const mover = await user("move-pack");
    const moverPack = await membership(mover, pack5, 5);
    const { bookingId: moved } = await booked(mover, await session(WED));
    const toThu = await session(THU);
    const first = await moveBooking(client, moved, toThu);
    const after = await bookingRow(moved);
    check(
      first.ok &&
        Number(after.session) === toThu &&
        after.status === "booked" &&
        (await visitsOf(moverPack)) === 4,
      "a move updates the same booking onto the new class, and neither refunds nor spends a visit",
    );

    const laterThu = await session(THU);
    check(
      (await moveBooking(client, moved, laterThu)).ok,
      "changing the hour on the same day is allowed",
    );
    const noop = await moveBooking(client, moved, laterThu);
    check(
      noop.ok && Number((await bookingRow(moved)).session) === laterThu,
      "dropping onto the class it is already in changes nothing",
    );

    const full = await session(FRI, 1);
    const occupant = await user("move-occupant");
    await unlimitedMarch(occupant);
    await booked(occupant, full);
    const intoFull = await moveBooking(client, moved, full);
    check(
      intoFull.ok &&
        (await count(
          `FROM bookings WHERE class_session_id = $1 AND status <> 'cancelled'`,
          [full],
        )) === 2,
      "staff can move someone onto a full class, over its capacity",
    );
    const newcomer = await user("move-newcomer");
    await unlimitedMarch(newcomer);
    const overFull = await book(newcomer, full);
    check(
      !overFull.ok && overFull.error.includes("γεμάτο"),
      "a new booking onto a full class is still refused",
    );
    await moveBooking(client, moved, laterThu);

    await booked(mover, await session(FRI));
    const clash = await moveBooking(client, moved, await session(FRI));
    check(
      !clash.ok && clash.error.includes("εκείνη την ημέρα"),
      "moving onto a day the member already has a class is refused",
    );

    const intoCancelled = await moveBooking(
      client,
      moved,
      await session(MON, 10, "cancelled"),
    );
    check(
      !intoCancelled.ok && intoCancelled.error.includes("ακυρωθεί"),
      "moving onto a cancelled class is refused",
    );

    const owing = await user("move-owing");
    await membership(owing, pack12, 0);
    const { bookingId: onPromise } = await booked(owing, await session(MON));
    check(
      (await moveBooking(client, onPromise, await session(TUE))).ok,
      "a member who owes money can still be moved",
    );

    const monthly = await user("move-monthly");
    await unlimitedMarch(monthly);
    const { bookingId: inMarch } = await booked(monthly, await session(MON));
    const pastIt = await moveBooking(client, inMarch, await session("2031-04-07"));
    check(
      !pastIt.ok && pastIt.error.includes("δεν καλύπτει"),
      "a move outside the paying membership's cover is refused",
    );

    const returner = await user("move-returner");
    await unlimitedMarch(returner);
    const classA = await session(MON);
    const { bookingId: leftA } = await booked(returner, classA);
    await cancelBooking(client, leftA);
    const { bookingId: onB } = await booked(returner, await session(TUE));
    const backToA = await moveBooking(client, onB, classA);
    check(
      backToA.ok &&
        (await count(
          "FROM bookings WHERE user_id = $1 AND class_session_id = $2",
          [returner, classA],
        )) === 1 &&
        Number((await bookingRow(onB)).session) === classA,
      "an old cancellation on the destination does not block the move",
    );

    await client.query("UPDATE bookings SET status = 'checked_in' WHERE id = $1", [inMarch]);
    check(
      !(await moveBooking(client, inMarch, await session(TUE))).ok,
      "a checked-in booking cannot be moved",
    );

    // With check-in off a booking on a finished class still reads as booked.
    const late = await user("move-late");
    await unlimitedMarch(late);
    const running = await session(MON);
    const { bookingId: onRunning } = await booked(late, running);
    await client.query(
      `UPDATE class_sessions SET starts_at = now() - interval '30 minutes',
         ends_at = now() + interval '30 minutes' WHERE id = $1`,
      [running],
    );
    check(
      (await moveBooking(client, onRunning, await session(WED))).ok,
      "a booking on a class under way can still be moved to a later one",
    );

    const came = await user("move-came");
    await unlimitedMarch(came);
    const finished = await session(MON);
    const { bookingId: attended } = await booked(came, finished);
    await client.query(
      `UPDATE class_sessions SET starts_at = now() - interval '2 hours',
         ends_at = now() - interval '1 hour' WHERE id = $1`,
      [finished],
    );
    const movedAfter = await moveBooking(client, attended, await session(THU));
    check(
      !movedAfter.ok &&
        movedAfter.error.includes("δεν έχει γίνει") &&
        Number((await bookingRow(attended)).session) === finished,
      "a booking on a finished class cannot be moved",
    );
    const cancelledAfter = await cancelStaffBooking(client, attended);
    check(
      !cancelledAfter.ok &&
        cancelledAfter.error.includes("δεν έχει γίνει") &&
        (await statusOf(attended)) === "booked",
      "staff cannot cancel a booking on a finished class",
    );
    check(
      (await cancelStaffBooking(client, onRunning)).ok,
      "staff can cancel a booking whose class has not ended",
    );
    check(
      (await moveTargets(client, attended))?.classes.length === 0,
      "a booking on a finished class has nowhere to move",
    );

    const intoPast = await moveBooking(client, moved, await session("2020-01-06"));
    check(
      !intoPast.ok && intoPast.error.includes("ήδη γίνει"),
      "nobody can be moved into a class that has ended",
    );
  }

  // ----- where a booking can move ---------------------------------------
  {
    const u = await user("targets");
    // Covers Monday to Wednesday only.
    await membership(u, unlimited, null, "2031-03-01", "2031-03-05");
    const home = await session(MON);
    const { bookingId } = await booked(u, home);
    const tueFull = await session(TUE, 1);
    const occupant = await user("targets-occupant");
    await unlimitedMarch(occupant);
    await booked(occupant, tueFull);
    const tueCancelled = await session(TUE, 10, "cancelled");
    const wedTaken = await session(WED);
    await booked(u, await session(WED));
    const thu = await session(THU);

    const ids = new Set((await moveTargets(client, bookingId))?.classes.map((c) => Number(c.id)));
    check(ids.has(tueFull), "a full class is somewhere to move, over capacity");
    check(!ids.has(home), "the class it is in is not a target");
    check(!ids.has(tueCancelled), "a cancelled class is not a target");
    check(!ids.has(wedTaken), "a day the member already has a class is not a target");
    check(!ids.has(thu), "a day the paying membership does not cover is not a target");
    check((await moveTargets(client, -1)) === null, "an unknown booking has no targets");
  }

  // ----- check-in ------------------------------------------------------
  {
    const u = await user("checkin");
    const p = await membership(u, pack5, 5);
    const { bookingId: id } = await booked(u, await session(MON));
    const marked = await checkInBooking(client, id);
    check(
      marked.ok &&
        (await statusOf(id)) === "checked_in" &&
        (await visitsOf(p)) === 4,
      "check-in marks the booking present and moves no visit",
    );
    check(!(await checkInBooking(client, id)).ok, "checking in twice is refused");
    check(
      !(await cancelBooking(client, id)).ok,
      "a checked-in booking cannot be cancelled",
    );
    const back = await undoCheckIn(client, id);
    check(
      back.ok && (await statusOf(id)) === "booked",
      "undo returns it to a plain booking",
    );
    check(!(await undoCheckIn(client, id)).ok, "undoing twice is refused");

    const owing = await user("checkin-owing");
    await membership(owing, pack12, 0);
    const { bookingId: promised } = await booked(owing, await session(TUE));
    check(
      (await checkInBooking(client, promised)).ok,
      "a member who owes money can still be checked in",
    );
  }
  {
    const a = await user("roll-a");
    const b = await user("roll-b");
    await unlimitedMarch(a);
    await unlimitedMarch(b);
    const cls = await session(WED);
    const { bookingId: idA } = await booked(a, cls);
    const { bookingId: idB } = await booked(b, cls);
    await checkInBooking(client, idB);

    const saved = await saveSessionCheckIns(client, cls, new Set([idA]));
    check(
      saved.checkedIn === 1 &&
        saved.undone === 1 &&
        saved.refused.length === 0 &&
        (await statusOf(idA)) === "checked_in" &&
        (await statusOf(idB)) === "booked",
      "saving a class checks in who is ticked and undoes who is not",
    );
    const again = await saveSessionCheckIns(client, cls, new Set([idA]));
    check(
      again.checkedIn === 0 && again.undone === 0,
      "saving the same roll call again writes nothing",
    );

    await cancelBooking(client, idB);
    const withGone = await saveSessionCheckIns(client, cls, new Set([idA, idB]));
    check(
      withGone.refused.length === 0 && (await statusOf(idB)) === "cancelled",
      "a cancelled booking is left out of the class entirely",
    );

    const other = await saveSessionCheckIns(client, await session(THU), new Set([idA]));
    check(
      other.checkedIn === 0 && (await statusOf(idA)) === "checked_in",
      "saving another class leaves this one alone",
    );
  }

  // ----- the board's read ----------------------------------------------
  {
    const paying = await user("week-paying");
    await unlimitedMarch(paying);
    const owing = await user("week-owing");
    await membership(owing, pack12, 0);
    const leaver = await user("week-leaver");
    await unlimitedMarch(leaver);

    const inWeek = await session(WED);
    await booked(paying, inWeek);
    const promised = await booked(owing, inWeek);
    await booked(paying, await session("2031-03-10"));
    const left = await booked(leaver, await session(THU));
    await cancelBooking(client, left.bookingId);

    const week = await listWeekBookings(MON, client);
    const mine = week.filter((w) =>
      [paying, owing, leaver].includes(Number(w.user_id)),
    );
    check(
      mine.length === 2 && mine.every((w) => Number(w.session_id) === inWeek),
      "the week's bookings leave out cancellations and other weeks",
    );
    const flag = (u: number) =>
      mine.find((w) => Number(w.user_id) === u)?.unpaid;
    check(
      flag(owing) === true && flag(paying) === false,
      "and flag who is booked on an unpaid membership",
    );
    const owed = mine.find((w) => Number(w.user_id) === owing);
    check(
      Number(owed?.membership_id) === promised.membershipId &&
        owed?.plan_name === "check plan",
      "and carry the membership paying for each booking, with its plan",
    );
  }

  // ----- who can be added to a class -----------------------------------
  {
    const cls = await session(WED);
    const cand = (tag: string) => user(`cand-${tag}`);

    const covered = await cand("covered");
    await unlimitedMarch(covered);
    const inIt = await cand("in-it");
    await unlimitedMarch(inIt);
    await booked(inIt, cls);
    const owing = await cand("owing");
    await membership(owing, pack12, 0);
    const promise = await booked(owing, await session(MON));
    const busy = await cand("busy");
    await unlimitedMarch(busy);
    await booked(busy, await session(WED));
    const never = await cand("never");
    const friend = await cand("friend");
    await client.query(
      "UPDATE memberships SET status = 'inactive' WHERE id = $1",
      [await membership(friend, free, null)],
    );
    const lapsed = await cand("lapsed");
    await membership(lapsed, pack12, 0);
    const early = await cand("early");
    await membership(early, month12, 12, "2031-03-20", "2031-04-20");
    const gone = await cand("gone");
    await client.query("UPDATE users SET status = 'inactive' WHERE id = $1", [
      gone,
    ]);

    const list = (await bookingCandidates(cls, "cand-", client)) ?? [];
    const of = (u: number) => list.find((c) => Number(c.user_id) === u);
    check(
      of(covered)?.status === "ok" &&
        of(inIt)?.status === "booked" &&
        of(busy)?.status === "same_day" &&
        of(never)?.status === "never" &&
        of(friend)?.status === "free",
      "the add sheet marks who is covered, already in, busy that day, never had a membership, or last held a free one",
    );
    check(
      of(owing)?.status === "owes" &&
        Number(of(owing)?.owed?.id) === promise.membershipId &&
        of(owing)?.owed?.amount_cents === 6000,
      "a member who owes shows the membership to collect first",
    );
    check(
      of(lapsed)?.status === "no_coverage" &&
        Number(of(lapsed)?.opens?.id) === pack12 &&
        of(lapsed)?.opens?.price_cents === 6000 &&
        of(early)?.status === "overlap" &&
        Boolean(of(early)?.overlap?.includes("20/03/2031")),
      "no coverage shows the plan and price it opens, or the period a new one would overlap",
    );
    check(
      list.length === 8 && of(gone) === undefined,
      "an inactive member is not offered",
    );
    const found = await bookingCandidates(cls, "cand-lapsed", client);
    check(
      found?.length === 1 && Number(found[0].user_id) === lapsed,
      "the search narrows the list",
    );
    check(
      (await bookingCandidates(0, "", client)) === null,
      "an unknown class has no list",
    );

    const agrees: boolean[] = [];
    for (const c of list) {
      const r = await book(Number(c.user_id), cls);
      const opens = c.status === "no_coverage";
      agrees.push(
        r.ok
          ? (c.status === "ok" || opens) && r.createdMembership === opens
          : c.status !== "ok" && !opens,
      );
    }
    check(
      agrees.every(Boolean),
      "and booking each of them does what the add sheet said",
    );
  }

  // ----- cancelling a class --------------------------------------------
  {
    const cls = await session(TUE);

    const packer = await user("cancel-pack");
    const packed = await membership(packer, pack5, 5);
    await booked(packer, cls);

    const came = await user("cancel-came");
    const cameOn = await membership(came, pack5, 5);
    const { bookingId: attended } = await booked(came, cls);
    await checkInBooking(client, attended);

    const promiser = await user("cancel-promise");
    await membership(promiser, pack12, 0);
    const { membershipId: promiseId } = await booked(promiser, cls);

    const twice = await user("cancel-twice");
    await membership(twice, pack12, 0);
    const { membershipId: sharedId } = await booked(twice, cls);
    await client.query(
      `INSERT INTO bookings (user_id, class_session_id, membership_id)
       VALUES ($1, $2, $3)`,
      [twice, await session(WED), sharedId],
    );

    const r = await cancelSession(client, cls);
    check(
      r.ok && r.cancelled === 2 && r.voided === 1 && (await visitsOf(packed)) === 5,
      "cancelling a class cancels its bookings, returns their visits, and voids a promise made for it alone",
    );
    check(
      (await statusOf(attended)) === "checked_in" && (await visitsOf(cameOn)) === 4,
      "a member who already checked in keeps the booking and the visit spent",
    );
    check(
      (await count("FROM memberships WHERE id = $1", [promiseId])) === 0 &&
        (await count("FROM memberships WHERE id = $1", [sharedId])) === 1,
      "the promise made only for this class goes, one paying for another stays",
    );
    const late = await book(await user("cancel-late"), cls);
    check(
      !late.ok && late.error.includes("ακυρωθεί"),
      "a cancelled class cannot be booked",
    );
  }

  // ----- the member's schedule, as the phone receives it -------------
  {
    const today = "2031-08-18";
    const edgeIn = await session("2030-08-01");
    const edgeOut = await session("2030-07-31");
    const far = await session("2031-11-03");
    const off = await session("2031-08-21", 10, "cancelled");
    const cls = await session("2031-08-20", 8);
    await client.query("UPDATE class_sessions SET notes = $1 WHERE id = $2", [
      "coach off sick, cover by Nikos",
      cls,
    ]);

    const member = async (tag: string) => {
      const u = await user(tag);
      await membership(u, unlimited, null);
      return u;
    };
    const a = await member("sched-a");
    const b = await member("sched-b");
    const c = await member("sched-c");
    const aBooking = await booked(a, cls);
    const bBooking = await booked(b, cls);
    const cBooking = await booked(c, cls);
    await cancelBooking(client, cBooking.bookingId);
    await checkInBooking(client, aBooking.bookingId);

    const view = (u: number) => memberSchedule(u, today, client);
    const find = <T extends { id: string }>(rows: T[], id: number) =>
      rows.find((r) => Number(r.id) === id);

    const seenByA = await view(a);
    check(
      Boolean(find(seenByA, edgeIn)) && !find(seenByA, edgeOut),
      "the schedule reaches back to the 1st of the month a year ago and no further",
    );
    check(Boolean(find(seenByA, far)), "and has no forward limit");
    check(
      find(seenByA, off)?.status === "cancelled",
      "a cancelled class is still listed, marked cancelled",
    );
    check(
      find(seenByA, cls)?.booked === 2,
      "places taken counts the checked-in and the booked, not the cancelled",
    );
    check(
      find(seenByA, cls)?.my_booking?.id === String(aBooking.bookingId) &&
        find(seenByA, cls)?.my_booking?.status === "checked_in",
      "a member sees their own booking and its state",
    );
    check(
      find(await view(b), cls)?.my_booking?.id === String(bBooking.bookingId),
      "and never another member's",
    );
    check(
      find(await view(c), cls)?.my_booking === null,
      "a cancelled booking shows as not booked",
    );
    const json = JSON.stringify(seenByA);
    check(
      !json.includes("Nikos") && !json.includes("sched-b"),
      "staff notes and other members' names never reach the phone",
    );
  }

  // ----- a member booking and cancelling from the app ----------------
  {
    const covered = async (tag: string) => {
      const u = await user(tag);
      await membership(u, unlimited, null, "2020-01-01");
      return u;
    };
    const at = (when: string) =>
      newId(
        `INSERT INTO class_sessions (starts_at, ends_at, capacity)
         VALUES (${when}, ${when} + interval '1 hour', 10) RETURNING id`,
        [],
      );
    const started = await at("now() - interval '30 minutes'");
    const soon = await at("now() + interval '30 minutes'");
    const later = await at("now() + interval '1 day'");
    const app = true;

    const walker = await covered("app-walker");
    const tooLate = await bookMember(client, walker, started, app);
    check(
      !tooLate.ok && tooLate.error.includes("ξεκινήσει"),
      "a member cannot book a class that has started",
    );
    const walkIn = await booked(walker, started);
    check(walkIn.ok, "staff still can, which is how a walk-in is recorded");
    check(
      !(await cancelOwnBooking(client, walkIn.bookingId, walker)).ok,
      "and a member cannot cancel a class that has started",
    );

    const early = await covered("app-early");
    const justInTime = await bookMember(client, early, soon, app);
    check(justInTime.ok, "a member can book until the class starts");
    const lastHour = Number(justInTime.ok && justInTime.bookingId);
    const refused = await cancelOwnBooking(client, lastHour, early);
    check(
      !refused.ok &&
        refused.error.includes(String(MEMBER_CANCEL_CUTOFF_MINUTES)) &&
        (await statusOf(lastHour)) === "booked",
      "a member cannot cancel within the hour before the class, and the booking stays",
    );
    check(
      (await cancelBooking(client, lastHour)).ok,
      "staff still can cancel it at the desk",
    );

    const packer = await user("app-packer");
    const pack = await membership(packer, pack5, 5, "2020-01-01");
    const ahead = await bookMember(client, packer, later, app);
    const aheadId = Number(ahead.ok && ahead.bookingId);
    check(
      (await cancelOwnBooking(client, aheadId, packer)).ok &&
        (await visitsOf(pack)) === 5,
      "a member can cancel more than an hour ahead, and gets the visit back",
    );

    const other = await covered("app-other");
    const theirs = await bookMember(client, other, later, app);
    const theirsId = Number(theirs.ok && theirs.bookingId);
    const stolen = await cancelOwnBooking(client, theirsId, packer);
    check(
      !stolen.ok &&
        stolen.error === "Άγνωστη κράτηση." &&
        (await statusOf(theirsId)) === "booked",
      "a member cannot cancel someone else's booking, and is not told it exists",
    );

    const promiser = await user("app-promiser");
    await membership(promiser, pack12, 0, "2020-01-01");
    const promised = await bookMember(client, promiser, later, app);
    check(
      promised.ok && promised.createdMembership,
      "with no coverage a member books at once, on a new unpaid membership",
    );
    const gated = await bookMember(client, promiser, soon, app);
    check(
      !gated.ok && gated.error.startsWith("Εκκρεμεί"),
      "and while it is unpaid, the next booking is refused in the member's wording",
    );
    const takenBack = await cancelOwnBooking(
      client,
      Number(promised.ok && promised.bookingId),
      promiser,
    );
    check(
      takenBack.ok &&
        takenBack.unpaidLeftCents === null &&
        (await count("FROM memberships WHERE user_id = $1", [promiser])) === 1 &&
        (await count("FROM bookings WHERE user_id = $1", [promiser])) === 0,
      "a member cancelling the only booking on a promise takes the promise back with it",
    );
    const anew = await bookMember(client, promiser, soon, app);
    check(
      anew.ok && anew.createdMembership,
      "and can book again, on a fresh unpaid membership",
    );

    const twice = await covered("app-twice");
    const at18 = await at("timestamp '2031-12-01 18:00'");
    const at19 = await at("timestamp '2031-12-01 19:00'");
    await bookMember(client, twice, at18, app);
    const again = await bookMember(client, twice, at18, app);
    check(
      !again.ok && again.error.startsWith("Έχεις ήδη κλείσει θέση σε αυτό"),
      "a member is told in their own words that they already hold that class",
    );
    const sameDay = await bookMember(client, twice, at19, app);
    check(
      !sameDay.ok && sameDay.error.includes("αυτή την ημέρα"),
      "and that they already hold another class that day",
    );
    const atDesk = await book(twice, at19);
    check(
      !atDesk.ok && atDesk.error.startsWith("Το μέλος"),
      "while staff at the desk still get the staff wording",
    );

    const checkIn = async (tag: string, when: number) => {
      const u = await covered(tag);
      return { u, id: (await booked(u, when)).bookingId };
    };
    const opening = await at(
      `now() + interval '${MEMBER_CHECK_IN_OPENS_MINUTES - 1} minutes'`,
    );
    const ended = await at("now() - interval '2 hours'");

    const punctual = await checkIn("in-punctual", opening);
    check(
      (await checkInByMember(client, punctual.id, punctual.u)).ok &&
        (await statusOf(punctual.id)) === "checked_in",
      "a member can check in just before the class starts",
    );
    check(
      (await checkInByMember(client, punctual.id, punctual.u)).ok,
      "and tapping again, or after staff ticked them, is not an error",
    );
    const running = await checkIn("in-running", started);
    check(
      (await checkInByMember(client, running.id, running.u)).ok,
      "a member can check in while the class is running",
    );
    const eager = await checkIn("in-eager", soon);
    const tooSoon = await checkInByMember(client, eager.id, eager.u);
    check(
      !tooSoon.ok &&
        tooSoon.error.includes(String(MEMBER_CHECK_IN_OPENS_MINUTES)) &&
        (await statusOf(eager.id)) === "booked",
      "a member cannot check in earlier than that",
    );
    const tardy = await checkIn("in-tardy", ended);
    check(
      !(await checkInByMember(client, tardy.id, tardy.u)).ok &&
        (await statusOf(tardy.id)) === "booked",
      "nor after the class has ended",
    );
    const nosy = await checkInByMember(client, eager.id, punctual.u);
    check(
      !nosy.ok && nosy.error === "Άγνωστη κράτηση.",
      "a member cannot check in someone else",
    );
  }

  // ----- classes that clash on the schedule ----------------------------
  {
    const day = "2031-06-02";
    const at = (start: string, end: string, status = "scheduled") =>
      newId(
        `INSERT INTO class_sessions (starts_at, ends_at, capacity, status)
         VALUES ($1::date + $2::time, $1::date + $3::time, 8, $4) RETURNING id`,
        [day, start, end, status],
      );
    const evening = await at("18:00", "19:00");
    await at("20:00", "21:00", "cancelled");
    const clash = (start: string, end: string, except: number | null = null) =>
      overlappingSession(client, day, start, end, except);

    check((await clash("18:30", "19:30")) === "18:00-19:00", "a class that overlaps another is found");
    check(
      (await clash("19:00", "20:00")) === null && (await clash("17:00", "18:00")) === null,
      "back to back is not an overlap",
    );
    check((await clash("18:00", "19:00", evening)) === null, "a class does not clash with itself when edited");
    check((await clash("20:15", "21:15")) === "20:00-21:00", "a cancelled class still holds its time");
    check((await overlappingSession(client, "2031-06-03", "18:00", "19:00")) === null, "another day is free");
  }
});
