import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { monthTake } from "@/lib/dashboard";
import { withTransaction } from "@/lib/db";
import { adminMemberships, postMembership } from "@/lib/memberships";

/**
 * The memberships in `scope` (current, or a page of all from `before`)
 * matching `q`, with this month's takings.
 */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const params = new URL(request.url).searchParams;
  const [list, month] = await Promise.all([
    adminMemberships(
      params.get("scope") ?? "current",
      params.get("q") ?? "",
      params.get("before"),
    ),
    monthTake(),
  ]);
  if (!list) return fail("Άγνωστη σελίδα.");
  return Response.json(
    { ...list, month },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}

/** Records a membership; `paid` true collects it today. Refused on the start date when it overlaps another. */
export async function POST(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");

  const result = await withTransaction((client) =>
    postMembership(client, body, admin.userId),
  );
  if ("error" in result) return refused(result);
  return Response.json({ id: result.id }, { status: 201 });
}
