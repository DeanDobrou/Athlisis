import { fail, requireAdminApi } from "@/lib/api";
import { moveTargets } from "@/lib/bookings";
import { withTransaction } from "@/lib/db";
import { parseId } from "@/lib/utils";

type Context = { params: Promise<{ id: string }> };

/** The phone's move sheet: the booking, and the classes of its week it can move to. */
export async function GET(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  const targets = id === null ? null : await withTransaction((client) => moveTargets(client, id));
  if (!targets) return fail("Άγνωστη κράτηση.", 404);
  return Response.json(targets, { headers: { "Cache-Control": "private, no-cache" } });
}
