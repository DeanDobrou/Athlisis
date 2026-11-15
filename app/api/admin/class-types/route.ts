import { requireAdminApi } from "@/lib/api";
import { listClassTypes } from "@/lib/class-types";
import { SLOTS } from "@/lib/slots";

/** The class form's choices: every class type and the gym's usual time slots. */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  return Response.json(
    { types: await listClassTypes(), slots: SLOTS },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}
