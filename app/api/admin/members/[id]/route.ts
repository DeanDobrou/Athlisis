import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { withTransaction } from "@/lib/db";
import { deleteMember, getMemberRow, patchMember } from "@/lib/members";
import { listMembershipsForMember } from "@/lib/memberships";
import { parseId } from "@/lib/utils";

type Context = { params: Promise<{ id: string }> };

const unknown = () => fail("Άγνωστο μέλος.", 404);

/** The member card's reply: the member with their coverage, and every membership they hold. */
async function card(id: number): Promise<Response> {
  const [member, memberships] = await Promise.all([
    getMemberRow(id),
    listMembershipsForMember(id),
  ]);
  if (!member) return unknown();
  return Response.json(
    { member, memberships },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}

/** One member for the member card. */
export async function GET(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  return id === null ? unknown() : card(id);
}

/** Saves the fields sent and replies like GET. */
export async function PATCH(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();
  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");

  const failed = await withTransaction((client) =>
    patchMember(id, body, admin.userId, client),
  );
  if (failed) return refused(failed);
  return card(id);
}

/** Deletes a member with no history; refused for one with memberships or bookings. */
export async function DELETE(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();

  const failed = await deleteMember(id, admin.userId);
  if (failed) return refused(failed);
  return Response.json({ ok: true });
}
