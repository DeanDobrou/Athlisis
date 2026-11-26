import { fail, refused, requireAdminApi } from "@/lib/api";
import { restoreSession } from "@/lib/class-sessions";
import { parseId } from "@/lib/utils";

/** Brings a cancelled class back; its bookings stay cancelled, and `notice` says so. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return fail("Άγνωστο μάθημα.", 404);

  const failed = await restoreSession(id);
  if (failed) return refused(failed);
  return Response.json({ notice: "Το μάθημα επανήλθε. Οι κρατήσεις δεν επιστρέφουν." });
}
