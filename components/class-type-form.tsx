"use client";

import { useActionState, useState } from "react";

import type { ClassTypeFormState } from "@/app/actions/class-types";
import { ActionForm, FormActions, FormField } from "@/components/action-form";
import { ClassTypeIcon } from "@/components/class-type-icon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CLASS_TYPE_ICONS } from "@/lib/class-type-icons";
import type { ClassType } from "@/lib/class-types";
import { guarded } from "@/lib/utils";

const DEFAULT_COLOR = "#E5484D";

export function ClassTypeForm({
  action,
  classType,
  submitLabel,
}: {
  action: (
    prev: ClassTypeFormState,
    formData: FormData,
  ) => Promise<ClassTypeFormState>;
  classType?: ClassType;
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(
    guarded(action),
    undefined,
  );
  // Only so the icons below preview in the colour being picked.
  const [color, setColor] = useState(classType?.color_hex ?? DEFAULT_COLOR);

  return (
    <ActionForm
      state={state}
      action={formAction}
      className="max-w-xl space-y-4"
    >
      {classType && <input type="hidden" name="id" value={classType.id} />}

      <FormField name="name">
        <Label htmlFor="name">Όνομα</Label>
        <Input
          id="name"
          name="name"
          defaultValue={classType?.name}
          placeholder="Metcon"
          required
        />
      </FormField>

      <FormField name="color_hex">
        <Label htmlFor="color_hex">Χρώμα</Label>
        {/* Native colour input: the OS picker is better than anything worth
            building, and it works on mobile too. */}
        <Input
          id="color_hex"
          name="color_hex"
          type="color"
          defaultValue={classType?.color_hex ?? DEFAULT_COLOR}
          onChange={(event) => setColor(event.target.value)}
          className="h-9 w-20 p-1"
        />
        <p className="text-muted-foreground text-xs">
          Ξεχωρίζει τα μαθήματα στο πρόγραμμα. Ένα μάθημα μπορεί να έχει
          πολλούς τύπους, οπότε κράτα τα χρώματα διακριτά.
        </p>
      </FormField>

      <FormField name="icon">
        {/* Real radios underneath, like ChoiceRow: the form submits the key
            with no state and arrow keys move between the drawings. */}
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Εικονίδιο</legend>
          <div className="flex flex-wrap gap-2">
            {["", ...Object.keys(CLASS_TYPE_ICONS)].map((key) => (
              <label
                key={key}
                className="has-checked:border-primary has-checked:ring-primary has-focus-visible:border-ring has-focus-visible:ring-ring/50 hover:bg-muted flex h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg border px-2 has-checked:ring-1 has-focus-visible:ring-3"
              >
                <input
                  type="radio"
                  name="icon"
                  value={key}
                  defaultChecked={key === (classType?.icon ?? "")}
                  className="sr-only"
                />
                {key ? (
                  <span style={{ color }}>
                    <ClassTypeIcon icon={key} labelled className="size-6" />
                  </span>
                ) : (
                  <span className="text-muted-foreground text-xs">Κανένα</span>
                )}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-muted-foreground text-xs">
          Φαίνεται δίπλα στο μάθημα στην εφαρμογή των μελών, στο χρώμα του
          τύπου.
        </p>
      </FormField>

      <FormActions
        pending={pending}
        submitLabel={submitLabel}
        cancelHref="/class-types"
      />
    </ActionForm>
  );
}
