const MINIMUM: { ios: string | null; android: string | null } = {
  ios: null,
  android: null,
};

export function GET() {
  return Response.json({ minimum: MINIMUM });
}
