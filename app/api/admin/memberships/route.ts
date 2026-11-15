import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { monthTake } from "@/lib/dashboard";
import { withTransaction } from "@/lib/db";
import { adminMemberships, postMembership } from "@/lib/memberships";
import { listPlans } from "@/lib/plans";

/** Memberships of `plan` matching `q` in `filter`, with the counts, the total owed, this month's takings and the plans. */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const params = new URL(request.url).searchParams;
  const [list, month, plans] = await Promise.all([
    adminMemberships(
      params.get("filter") ?? "all",
      params.get("plan") ?? "",
      params.get("q") ?? "",
    ),
    monthTake(),
    listPlans(),
  ]);
  return Response.json(
    { ...list, month, plans },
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
