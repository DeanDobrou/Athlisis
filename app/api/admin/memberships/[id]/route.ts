import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { voidUnpaidMembership } from "@/lib/bookings";
import { withTransaction } from "@/lib/db";
import { getMembershipDetail, patchMembership } from "@/lib/memberships";
import { listPlans } from "@/lib/plans";
import { parseId } from "@/lib/utils";

type Context = { params: Promise<{ id: string }> };

const unknown = () => fail("Άγνωστη συνδρομή.", 404);

/** The Συνδρομή sheet's reply: the membership and every plan it can switch to. */
async function sheet(id: number): Promise<Response> {
  const [membership, plans] = await Promise.all([
    getMembershipDetail(id),
    listPlans(),
  ]);
  if (!membership) return unknown();
  return Response.json(
    { membership, plans },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}

/** One membership for the Συνδρομή sheet. */
export async function GET(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  return id === null ? unknown() : sheet(id);
}

/** Saves the fields sent; `paid` true collects today, false undoes it. */
export async function PATCH(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();
  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");

  const result = await withTransaction((client) =>
    patchMembership(client, id, body, admin.userId),
  );
  if ("error" in result) return refused(result);
  return sheet(id);
}

/** Deletes an unpaid membership and its bookings, refused once one of its classes has started. */
export async function DELETE(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();

  const result = await withTransaction((client) =>
    voidUnpaidMembership(client, id),
  );
  if (!result.ok) return refused({ error: result.error });
  return Response.json({ ok: true });
}
