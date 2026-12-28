import { createHash } from "node:crypto";

import { signedOut } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { memberSchedule } from "@/lib/class-sessions";
import { getMember } from "@/lib/members";
import { memberMemberships } from "@/lib/memberships";
import { memberWods } from "@/lib/wods";

/**
 * Everything the app shows, rebuilt on each request. Answers 304 with no body
 * when the app sends back the ETag of a copy that is still current.
 */
export async function GET(request: Request) {
  const session = await requireUser(request);
  if (!session) return signedOut();

  const [classes, wods, memberships, profile] = await Promise.all([
    memberSchedule(session.userId),
    memberWods(),
    memberMemberships(session.userId),
    getMember(String(session.userId)),
  ]);
  const body = JSON.stringify({ classes, wods, memberships, profile });
  const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };

  // Also accepts the weak W/"..." form a compressing proxy may send back.
  if (request.headers.get("if-none-match")?.replace(/^W\//, "") === etag) {
    return new Response(null, { status: 304, headers });
  }

  return new Response(body, {
    headers: { ...headers, "Content-Type": "application/json" },
  });
}
