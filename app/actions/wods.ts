"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { withTransaction } from "@/lib/db";
import { redirectSaved } from "@/lib/flash";
import { isRealDate } from "@/lib/gym-time";
import { requireAdmin } from "@/lib/session";
import {
  type ActionResult,
  type FormError,
  formFields,
  parseId,
} from "@/lib/utils";
import * as wods from "@/lib/wods";

export type WodFormState = FormError | undefined;

const weekPath = (week: string) =>
  isRealDate(week) ? `/wods?week=${week}` : "/wods";

/** Every screen that shows a class's WOD. */
function revalidateWods() {
  revalidatePath("/wods");
  revalidatePath("/schedule");
}

export async function createWod(
  _prev: WodFormState,
  formData: FormData,
): Promise<WodFormState> {
  const admin = await requireAdmin();

  const result = await withTransaction((client) =>
    wods.createWod(
      client,
      admin.userId,
      formFields(formData),
      formData.getAll("class_ids"),
    ),
  );
  if ("error" in result) return result;

  revalidateWods();
  await redirectSaved(weekPath(String(formData.get("week") ?? "")));
}

export async function updateWod(
  _prev: WodFormState,
  formData: FormData,
): Promise<WodFormState> {
  await requireAdmin();

  const id = parseId(String(formData.get("id") ?? ""));
  if (id === null) return { error: "Άγνωστο WOD." };

  const failed = await withTransaction((client) =>
    wods.updateWod(
      client,
      id,
      formFields(formData),
      formData.getAll("class_ids"),
      formData.getAll("shown_class_ids"),
    ),
  );
  if (failed) return failed;

  revalidateWods();
  await redirectSaved(weekPath(String(formData.get("week") ?? "")));
}

export async function publishWod(
  rawId: string,
  published: boolean,
): Promise<ActionResult> {
  await requireAdmin();

  const id = parseId(rawId);
  if (id === null) return { error: "Άγνωστο WOD." };

  const failed = await wods.publishWod(id, published);
  if (failed) return failed;

  revalidateWods();
  return undefined;
}

export async function deleteWod(
  rawId: string,
  week: string,
): Promise<ActionResult> {
  await requireAdmin();

  const id = parseId(rawId);
  if (id === null) return { error: "Άγνωστο WOD." };

  const failed = await wods.deleteWod(id);
  if (failed) return failed;

  revalidateWods();
  redirect(weekPath(week));
}
