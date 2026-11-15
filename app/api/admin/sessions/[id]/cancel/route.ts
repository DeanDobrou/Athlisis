import { fail, refused, requireAdminApi } from "@/lib/api";
import { cancelSession } from "@/lib/bookings";
import { withTransaction } from "@/lib/db";
import { parseId } from "@/lib/utils";

/** Cancels a class and its bookings, and says what went with it in `notice`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return fail("Άγνωστο μάθημα.", 404);

  const result = await withTransaction((client) => cancelSession(client, id));
  if (!result.ok) return refused({ error: result.error });
  return Response.json({ notice: result.notice });
}
