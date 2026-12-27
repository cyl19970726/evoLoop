-- Rolling back migration 225 is a later FORWARD migration (the project's migrations are down=false): take the writing of this column out of the code,
-- and copy this statement into the next numbered schema/NNN_*.sql with a migrations/NNN_*.mjs wrapper. The times in it are lost, the counts stay.
ALTER TABLE group_turn_observation DROP COLUMN bypass_sent_at;
