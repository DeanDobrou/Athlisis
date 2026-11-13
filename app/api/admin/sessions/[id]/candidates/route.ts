import { fail, requireAdminApi } from "@/lib/api";
import { bookingCandidates } from "@/lib/bookings";
import { parseId } from "@/lib/utils";

/** Active members matching `q`, each with what booking them into this class would do. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const candidates = id === null ? null : await bookingCandidates(id, q);
  if (!candidates) return fail("Άγνωστο μάθημα.", 404);

  return Response.json(
    { candidates },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}
