-- =====================================================================
-- 010 - class type icons
--
-- Which drawing a class type shows on the members' phones. The column
-- holds a key, not the drawing: each app keeps its own copy under that
-- key and colours it with color_hex. The keys the dashboard offers are
-- listed in lib/class-type-icons.ts.
--
-- No CHECK on the key, so adding a drawing later needs no migration. An
-- app that meets a key it does not know shows the type without an icon,
-- the same as NULL.
--
-- Matched on name, like the colours in 008, so a type that was renamed
-- is left without an icon for staff to pick one on the class types screen.
-- =====================================================================
ALTER TABLE class_types ADD COLUMN icon VARCHAR(30);

UPDATE class_types t SET icon = c.icon
FROM (VALUES
  ('Lower strength', 'squat'),
  ('Upper strength', 'arm'),
  ('Full body strength', 'body'),
  ('Weightlifting', 'lifter'),
  ('Metcon', 'heart'),
  ('Engine', 'engine'),
  ('Gymnastics', 'rings')
) AS c (name, icon)
WHERE t.name = c.name;
