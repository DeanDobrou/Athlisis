import { fail, signedOut } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { cancelOwnBooking } from "@/lib/bookings";
import { withTransaction } from "@/lib/db";
import { parseId } from "@/lib/utils";

/** Cancels one of the signed-in member's own bookings. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireUser(request);
  if (!session) return signedOut();

  const id = parseId((await params).id);
  if (id === null) return fail("Άγνωστη κράτηση.");

  const result = await withTransaction((client) =>
    cancelOwnBooking(client, id, session.userId),
  );
  if (!result.ok) return fail(result.error, 409);

  // Nothing is left owed to report: a promise this was the only booking on went with it.
  return Response.json({ ok: true });
}
