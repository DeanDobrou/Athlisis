import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import {
  deleteSession,
  getSession,
  listSessionBookings,
  updateSession,
} from "@/lib/class-sessions";
import { withTransaction } from "@/lib/db";
import { jsonFields, parseId } from "@/lib/utils";

type Context = { params: Promise<{ id: string }> };

const unknown = () => fail("Άγνωστο μάθημα.", 404);

/** The Μάθημα screen's reply: the class with who is booked on it. */
async function lesson(rawId: string): Promise<Response> {
  const cls = await getSession(rawId);
  if (!cls) return unknown();
  return Response.json(
    { ...cls, people: await listSessionBookings(cls.id) },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}

/** One class with who is booked on it, each with the plan paying for it. */
export async function GET(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  return lesson((await params).id);
}

/** Saves the whole class form, as the web does, and replies like GET. */
export async function PATCH(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();
  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");

  const types = Array.isArray(body.class_type_ids) ? body.class_type_ids : [];
  const result = await withTransaction((client) =>
    updateSession(client, id, jsonFields(body), types),
  );
  if ("error" in result) return refused(result);
  return lesson(String(id));
}

/** Deletes a class nobody ever booked; refused for one with bookings. */
export async function DELETE(request: Request, { params }: Context) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return unknown();

  const failed = await deleteSession(id);
  if (failed) return refused(failed);
  return Response.json({ ok: true });
}
