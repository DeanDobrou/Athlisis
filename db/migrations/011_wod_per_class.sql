-- =====================================================================
-- 011 - a class says which WOD it does
--
-- 001 gave a WOD a date and a class type, one of each, so every Metcon
-- on a Wednesday had to be the same workout. The gym does not work that
-- way: the 19:00 class may add weightlifting, and a coach may change the
-- 20:00 one after seeing who signed up.
--
-- So the class points at its WOD instead. Classes doing the same workout
-- share one row, and a class that differs points at its own. NULL means
-- no workout yet, which is how every class starts, copied ones included.
--
-- The date and the type go, and with them the one-per-day rule: the
-- class already has both, and a second copy is only free to disagree.
--
-- NO ACTION on the key, like the class types: a WOD that a class uses
-- cannot be deleted from under it.
--
-- Nothing has written to wods before this. If a database has rows anyway,
-- this stops rather than throwing their dates away.
-- =====================================================================
DO 'BEGIN IF EXISTS (SELECT 1 FROM wods) THEN RAISE EXCEPTION ''wods has rows: attach them to classes before 011 drops their dates''; END IF; END';

ALTER TABLE class_sessions ADD COLUMN wod_id BIGINT REFERENCES wods (id);

-- Postgres does not index the referencing side of a foreign key.
CREATE INDEX idx_sessions_wod ON class_sessions (wod_id);

-- Takes idx_wods_date and uq_wods_date_type with it.
ALTER TABLE wods
  DROP COLUMN wod_date,
  DROP COLUMN class_type_id;
