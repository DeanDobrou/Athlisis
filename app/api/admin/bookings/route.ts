import { fail, jsonBody, refused, requireAdminApi } from "@/lib/api";
import { bookMember } from "@/lib/bookings";
import { withTransaction } from "@/lib/db";
import { jsonFields, parseId } from "@/lib/utils";

/** Books `user_id` into `session_id`; with no coverage it opens an unpaid membership, as on the web. */
export async function POST(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  const body = await jsonBody(request);
  if (!body) return fail("Μη έγκυρο αίτημα.");
  const sent = jsonFields(body);
  const member = parseId(sent("user_id"));
  if (member === null) return fail("Διάλεξε μέλος.");
  const session = parseId(sent("session_id"));
  if (session === null) return fail("Άγνωστο μάθημα.");

  const result = await withTransaction((client) =>
    bookMember(client, member, session),
  );
  if (!result.ok) return refused({ error: result.error });

  return Response.json(
    {
      id: result.bookingId,
      membership_id: result.membershipId,
      created_membership: result.createdMembership,
    },
    { status: 201 },
  );
}
