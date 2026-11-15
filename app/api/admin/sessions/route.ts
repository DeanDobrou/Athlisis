import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { createSession } from "@/lib/class-sessions";
import { withTransaction } from "@/lib/db";
import { jsonFields } from "@/lib/utils";

/** Adds a class from the whole form: day, times, capacity and notes as text, and `class_type_ids`. */
export async function POST(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");

  const types = Array.isArray(body.class_type_ids) ? body.class_type_ids : [];
  const result = await withTransaction((client) =>
    createSession(client, jsonFields(body), types),
  );
  if ("error" in result) return refused(result);
  return Response.json(result, { status: 201 });
}
