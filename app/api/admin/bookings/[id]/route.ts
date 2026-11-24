import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { cancelStaffBooking, moveBooking } from "@/lib/bookings";
import { withTransaction } from "@/lib/db";
import { jsonFields, parseId } from "@/lib/utils";

type Context = { params: Promise<{ id: string }> };

const unknown = () => fail("Άγνωστη κράτηση.", 404);

/**
 * Cancels a booking. `unpaid_left_cents` is set when its membership is unpaid
 * with no booking left, so the phone can offer to delete it.
 */
export async function DELETE(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();

  const result = await withTransaction((client) => cancelStaffBooking(client, id));
  if (!result.ok) return refused({ error: result.error });

  return Response.json({
    ok: true,
    membership_id: result.membershipId,
    unpaid_left_cents: result.unpaidLeftCents,
  });
}

/** Moves a booking to the class in `session_id`. */
export async function PATCH(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();
  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");
  const target = parseId(jsonFields(body)("session_id"));
  if (target === null) return fail("Άγνωστο μάθημα.");

  const result = await withTransaction((client) =>
    moveBooking(client, id, target),
  );
  if (!result.ok) return refused({ error: result.error });

  return Response.json({ ok: true });
}
