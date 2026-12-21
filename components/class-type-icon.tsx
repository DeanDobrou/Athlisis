import {
  CLASS_TYPE_ICONS,
  type ClassTypeIconKey,
  isClassTypeIcon,
} from "@/lib/class-type-icons";
import { cn } from "@/lib/utils";

const OUTLINE = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const SOLID = { viewBox: "0 0 100 100", fill: "currentColor" } as const;

/** Copies of design/class-type-icons/<key>.svg. Change both together. */
const DRAWINGS: Record<
  ClassTypeIconKey,
  { svg: typeof OUTLINE | typeof SOLID; shapes: React.ReactNode }
> = {
  squat: {
    svg: SOLID,
    shapes: (
      <>
        <circle cx="49" cy="12.5" r="7.5" />
        <path d="M40.5 22 84 23A3.25 3.25 0 0 1 84 29.5L40.5 33A5.5 5.5 0 0 1 40.5 22Z" />
        <path d="M35 21A8.5 8.5 0 0 0 44.75 34.86C43.5 40 40.5 44.5 38 48L17.5 41.5C21 33.5 27 24 35 21Z" />
        <path d="M15.5 45.5 38 52.5 45 53.5 43 66.5C34 67.5 20 66 13.5 58 11 54 12.5 48 15.5 45.5Z" />
        <path d="M48 54C53 54.3 59 56 60.5 60 61.5 63 60.5 66 58.5 69L46.5 85.5 39.5 82.5C42 77.5 45 72.5 46 67Z" />
        <path d="M36.5 85.5 47 90C51 91 55 92.5 56 95 56.2 96.5 55 97 53.5 97H35C33.5 97 33 95.5 33.5 93.5Z" />
      </>
    ),
  },
  arm: {
    svg: OUTLINE,
    shapes: (
      <path d="M2.5 14C4.5 10.5 10 9 13 13l1-4.5C11.5 8 10.5 3.5 14 3c2.5-.4 5 1 4.8 4.5.7 2.5 2.7 6 1.7 9.5-1 3.5-7.5 4-18 3.5" />
    ),
  },
  body: {
    svg: SOLID,
    shapes: (
      <>
        <circle cx="50" cy="11.5" r="7.5" />
        <path d="M38 23H62C64.5 23 65 25.5 64.5 28L57.5 53H42.5L35.5 28C35 25.5 35.5 23 38 23Z" />
        <path d="M67 28C67 17 78.5 15.5 79.5 24.5L80.5 14C78.5 5 91.5 4.5 90.5 13L90.5 31C91 36 88 38.5 84 38.5C78 40 73 39.5 70.5 38C68 37 67 35 67 32.5Z" />
        <path d="M33 28C33 17 21.5 15.5 20.5 24.5L19.5 14C21.5 5 8.5 4.5 9.5 13L9.5 31C9 36 12 38.5 16 38.5C22 40 27 39.5 29.5 38C32 37 33 35 33 32.5Z" />
        <path d="M42 56H58L62.5 68H52L50 62.5L48 68H37.5Z" />
        <path d="M52 71H63C65.5 78 64.5 86 62.5 91.5L67 96.5H54.5C55 88 53.5 80 52 71Z" />
        <path d="M48 71H37C34.5 78 35.5 86 37.5 91.5L33 96.5H45.5C45 88 46.5 80 48 71Z" />
      </>
    ),
  },
  lifter: {
    svg: SOLID,
    shapes: (
      <>
        <circle cx="50" cy="22.5" r="8" />
        <path d="M41 34H59C61.5 34 62 36.5 61.5 39L58 56H42L38.5 39C38 36.5 38.5 34 41 34Z" />
        <path d="M26.5 42C26.5 36.5 35.5 36.5 35.5 42L29 76H20.5Z" />
        <path d="M73.5 42C73.5 36.5 64.5 36.5 64.5 42L71 76H79.5Z" />
        <path d="M39.5 65C39.5 58.5 48.5 58.5 48.5 65L47.5 90V97H32.5C32 93.5 34 91.5 38 90.5Z" />
        <path d="M60.5 65C60.5 58.5 51.5 58.5 51.5 65L52.5 90V97H67.5C68 93.5 66 91.5 62 90.5Z" />
        <circle cx="24.7" cy="80.5" r="5.2" />
        <circle cx="75.3" cy="80.5" r="5.2" />
        <rect x="2" y="78.5" width="96" height="4" rx="2" />
        <rect x="4" y="61" width="9" height="37" rx="3" />
        <rect x="87" y="61" width="9" height="37" rx="3" />
      </>
    ),
  },
  heart: {
    svg: OUTLINE,
    shapes: (
      <>
        <path d="M12 20.5 4.2 12.7a5.52 5.52 0 0 1 7.8-7.8 5.52 5.52 0 0 1 7.8 7.8Z" />
        <path d="M7 12.5h2l1.5-3 3 6 1.5-3h2" />
      </>
    ),
  },
  engine: {
    svg: OUTLINE,
    shapes: (
      <path d="M10 4h6M13 4v3M2 11v6M2 14h3M5 10h3l2-3h6v3h2.5v2h3v5h-3v2.5h-9l-2-2.5H5Z" />
    ),
  },
  rings: {
    svg: OUTLINE,
    shapes: (
      <>
        <path d="M6.5 2v11.5M17.5 2v11.5" />
        <circle cx="6.5" cy="17" r="3.5" />
        <circle cx="17.5" cy="17" r="3.5" />
      </>
    ),
  },
};

/**
 * A class type's drawing, in the current text colour. Renders nothing for a
 * type with no icon, or with a key this build does not know.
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
  const { svg, shapes } = DRAWINGS[icon];
  return (
    <svg
      {...svg}
      {...(labelled
        ? { role: "img", "aria-label": CLASS_TYPE_ICONS[icon] }
        : { "aria-hidden": true })}
      className={cn("size-5 shrink-0", className)}
    >
      {shapes}
    </svg>
  );
}
