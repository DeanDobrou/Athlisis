import { fail, refused, requireAdminApi } from "@/lib/api";
import { copySession } from "@/lib/class-sessions";
import { withTransaction } from "@/lib/db";
import { parseId } from "@/lib/utils";

/** Copies a class, with its types, capacity and notes, into the next free slot that day; replies with the copy's id and a notice naming the slot. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const id = parseId((await params).id);
  if (id === null) return fail("Άγνωστο μάθημα.", 404);

  const result = await withTransaction((client) => copySession(client, id));
  if ("error" in result) return refused(result);
  return Response.json(result, { status: 201 });
}
