import { fail, refused, requireAdminApi } from "@/lib/api";
import { resendWelcomeEmail } from "@/lib/members";
import { parseId } from "@/lib/utils";

/** Emails an active member the welcome email with a new temporary password. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return fail("Άγνωστο μέλος.", 404);

  const result = await resendWelcomeEmail(id);
  if (result && "error" in result) return refused(result);
  return Response.json(result ?? { ok: true });
}
