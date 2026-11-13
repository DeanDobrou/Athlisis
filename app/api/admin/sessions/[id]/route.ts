import { fail, requireAdminApi } from "@/lib/api";
import { getSession, listSessionBookings } from "@/lib/class-sessions";

/** One class with who is booked on it, each with the plan paying for it. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const cls = await getSession((await params).id);
  if (!cls) return fail("Άγνωστο μάθημα.", 404);

  return Response.json(
    { ...cls, people: await listSessionBookings(cls.id) },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}
