import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { adminMembers, createMember } from "@/lib/members";
import { jsonFields } from "@/lib/utils";

/** Every member, each with their summary and whether they have gone quiet. */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  return Response.json(await adminMembers(), {
    headers: { "Cache-Control": "private, no-cache" },
  });
}

/** Adds a member or an admin; a member gets the welcome email when `send_welcome_email` is true. */
export async function POST(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");

  const result = await createMember(
    jsonFields(body),
    body.send_welcome_email === true,
  );
  if ("error" in result) return refused(result);

  return Response.json(result, { status: 201 });
}
