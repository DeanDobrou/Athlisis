"use client";

import { useActionState } from "react";

import type { WodFormState } from "@/app/actions/wods";
import {
  ActionForm,
  ChoiceRow,
  FormActions,
  FormField,
} from "@/components/action-form";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ClassSession } from "@/lib/class-sessions";
import { formatDate, weekdayName } from "@/lib/gym-time";
import { guarded } from "@/lib/utils";
import { wodName } from "@/lib/wod-text";
import type { Wod } from "@/lib/wods";

const STATUS = { draft: "Πρόχειρο", published: "Δημοσιευμένο" };

/**
 * Create and edit a WOD and tick the classes that do it. `initial` fills the
 * fields; `id` is set only when editing, so a copy for one class starts from
 * the shared text and still saves as a new WOD.
 */
export function WodForm({
  action,
  id,
  initial,
  week,
  classes,
  ticked,
  submitLabel,
}: {
  action: (prev: WodFormState, formData: FormData) => Promise<WodFormState>;
  id?: string;
  initial?: Wod;
  /** The Monday whose classes are listed, and the week to go back to. */
  week: string;
  classes: ClassSession[];
  ticked: string[];
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(
    guarded(action),
    undefined,
  );
  const days = [...new Set(classes.map((c) => c.day))];

  return (
    <ActionForm
      state={state}
      action={formAction}
      className="max-w-2xl space-y-4"
    >
      {id && <input type="hidden" name="id" value={id} />}
      <input type="hidden" name="week" value={week} />

      <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
        <FormField name="title">
          <Label htmlFor="title">Τίτλος</Label>
          <Input
            id="title"
            name="title"
            defaultValue={initial?.title ?? ""}
            placeholder="Προαιρετικό, π.χ. Fran"
          />
        </FormField>
        <FormField name="time_cap_minutes">
          <Label htmlFor="time_cap_minutes">Time cap (λεπτά)</Label>
          <Input
            id="time_cap_minutes"
            name="time_cap_minutes"
            inputMode="decimal"
            defaultValue={
              initial?.time_cap_seconds
                ? String(initial.time_cap_seconds / 60).replace(".", ",")
                : ""
            }
            placeholder="Προαιρετικό"
          />
        </FormField>
      </div>

      <FormField name="description">
        <Label htmlFor="description">Προπόνηση</Label>
        <Textarea
          id="description"
          name="description"
          rows={10}
          className="min-h-48"
          defaultValue={initial?.description ?? ""}
          required
        />
      </FormField>

      <FormField name="class_ids">
        <span className="text-sm font-medium">Μαθήματα</span>
        {classes.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Αυτή η εβδομάδα δεν έχει μαθήματα. Το WOD αποθηκεύεται και το
            βάζεις σε μαθήματα αργότερα.
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {days.map((day) => (
              <fieldset key={day} className="grid content-start gap-3">
                <legend className="text-muted-foreground mb-2 text-sm">
                  {weekdayName(day)} - {formatDate(day)}
                </legend>
                {classes
                  .filter((c) => c.day === day)
                  .map((c) => (
                    <Label
                      key={c.id}
                      htmlFor={`class_${c.id}`}
                      className="flex items-start gap-2 leading-snug"
                    >
                      <input
                        type="hidden"
                        name="shown_class_ids"
                        value={c.id}
                      />
                      <Checkbox
                        id={`class_${c.id}`}
                        name="class_ids"
                        value={c.id}
                        defaultChecked={ticked.includes(c.id)}
                      />
                      <span className="min-w-0">
                        {c.start_time} - {c.end_time}{" "}
                        <span className="font-normal">
                          {c.types.map((t) => t.name).join(" + ")}
                        </span>
                        {c.wod && c.wod.id !== id && (
                          <span className="text-muted-foreground block truncate text-xs font-normal">
                            Έχει ήδη: {wodName(c.wod)}
                          </span>
                        )}
                      </span>
                    </Label>
                  ))}
              </fieldset>
            ))}
          </div>
        )}
      </FormField>

      <ChoiceRow
        name="status"
        label="Κατάσταση"
        options={STATUS}
        defaultValue={initial?.published ? "published" : "draft"}
      />
      <p className="text-muted-foreground text-xs">
        Το πρόχειρο το βλέπουν μόνο οι διαχειριστές.
      </p>

      <FormActions
        pending={pending}
        submitLabel={submitLabel}
        cancelHref={`/wods?week=${week}`}
      />
    </ActionForm>
  );
}
