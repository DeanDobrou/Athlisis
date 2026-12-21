/**
 * The drawings a class type can carry. The key is what the database stores
 * and what the phone receives; each app keeps its own copy of the drawing
 * under that key and colours it with the type's colour. Keys name the
 * picture, not the type, so a type can be renamed or share a drawing.
 *
 * The drawings themselves are public/class-type-icons/<key>.svg. To add one,
 * put its file there and its key here, then copy the file to the mobile app.
 */
export const CLASS_TYPE_ICONS = {
  squat: "Κάθισμα",
  arm: "Μπράτσο",
  body: "Σώμα",
  lifter: "Άρση βαρών",
  heart: "Καρδιά",
  engine: "Κινητήρας",
  rings: "Κρίκοι",
} as const;

export type ClassTypeIconKey = keyof typeof CLASS_TYPE_ICONS;

export function isClassTypeIcon(key: string): key is ClassTypeIconKey {
  return Object.hasOwn(CLASS_TYPE_ICONS, key);
}
