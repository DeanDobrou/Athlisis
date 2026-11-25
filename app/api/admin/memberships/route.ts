import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { monthTake } from "@/lib/dashboard";
import { withTransaction } from "@/lib/db";
import { currentMemberships, membershipPage, postMembership } from "@/lib/memberships";

/**
 * The memberships matching `q`: with `scope=all` a page of every one, from
 * `before`; otherwise the current ones, with this month's takings.
 */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const params = new URL(request.url).searchParams;
  const q = params.get("q") ?? "";
  const headers = { "Cache-Control": "private, no-cache" };
  if (params.get("scope") === "all") {
    const page = await membershipPage(q, params.get("before"));
    if (!page) return fail("Άγνωστη σελίδα.");
    return Response.json(page, { headers });
  }
  const [memberships, month] = await Promise.all([currentMemberships(q), monthTake()]);
  return Response.json({ memberships, month }, { headers });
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
