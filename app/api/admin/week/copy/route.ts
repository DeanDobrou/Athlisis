import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { copyLastWeek } from "@/lib/class-sessions";
import { withTransaction } from "@/lib/db";
import { isRealDate, weekStart } from "@/lib/gym-time";

/** Fills the week of `start` from the week before it, and says how many classes it copied in `notice`. */
export async function POST(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const body = await jsonBody(request);
  const start = typeof body?.start === "string" ? body.start : "";
  if (!isRealDate(start)) return fail("Άγνωστη εβδομάδα.");

  const result = await withTransaction((client) =>
    copyLastWeek(client, weekStart(start)),
  );
  if ("error" in result) return refused(result);
  return Response.json(result);
}
