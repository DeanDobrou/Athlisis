/** How a WOD reads in a list. Client-safe on purpose: the form shows it too. */

/** Its title, or its first line when it has none. */
export function wodName(wod: {
  title: string | null;
  description: string;
}): string {
  return wod.title ?? wod.description.trim().split("\n")[0];
}

/** The text under that name: all of it, or the lines after the first. */
export function wodBody(wod: {
  title: string | null;
  description: string;
}): string {
  if (wod.title) return wod.description;
  return wod.description.trim().split("\n").slice(1).join("\n").trim();
}

/** A time cap as minutes: 720 is 12′, 750 is 12:30. */
export function timeCap(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0
    ? `${minutes}′`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}
