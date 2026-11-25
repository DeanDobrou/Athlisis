import { requireAdminApi } from "@/lib/api";
import { listPlans } from "@/lib/plans";

/** Every plan, for the phone's new-membership form. */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  return Response.json(
    { plans: await listPlans() },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}
