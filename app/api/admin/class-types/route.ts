import { requireAdminApi } from "@/lib/api";
import { DEFAULT_CAPACITY } from "@/lib/class-sessions";
import { listClassTypes } from "@/lib/class-types";
import { DEFAULT_SLOT, SLOTS } from "@/lib/slots";

/** The class form's choices: every class type, the gym's usual time slots, and what a new class starts with. */
export async function GET(request: Request) {
  const admin = await requireAdminApi(request);
  if (admin instanceof Response) return admin;

  return Response.json(
    {
      types: await listClassTypes(),
      slots: SLOTS,
      default: {
        start_time: DEFAULT_SLOT.start,
        end_time: DEFAULT_SLOT.end,
        capacity: DEFAULT_CAPACITY,
      },
    },
    { headers: { "Cache-Control": "private, no-cache" } },
  );
}
