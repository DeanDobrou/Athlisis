import { CLASS_TYPE_ICONS, isClassTypeIcon } from "@/lib/class-type-icons";
import { cn } from "@/lib/utils";

/**
 * A class type's drawing, in the current text colour: the SVG file is a mask
 * over a block of that colour. Renders nothing for a type with no icon, or
 * with a key this build does not know.
 *
 * Decorative unless `labelled`: next to the type's name the name already says
 * it, on its own (the picker) the drawing's own name is read out.
 */
export function ClassTypeIcon({
  icon,
  labelled = false,
  className,
}: {
  icon: string | null;
  labelled?: boolean;
  className?: string;
}) {
  if (!icon || !isClassTypeIcon(icon)) return null;
  return (
    <span
      {...(labelled
        ? { role: "img", "aria-label": CLASS_TYPE_ICONS[icon] }
        : { "aria-hidden": true })}
      // forced-color-adjust: high contrast mode would repaint the background
      // in the page's own colour and hide the drawing.
      className={cn(
        "block size-5 shrink-0 bg-current forced-color-adjust-none",
        className,
      )}
      style={{
        mask: `url(/class-type-icons/${icon}.svg) center / contain no-repeat`,
      }}
    />
  );
}
