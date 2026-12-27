-- Where a group that is taken over (human) or paused was taken from, so that 交还 returns it there. NULL while the group is not held, and for one
-- held before this column existed (the page hands those back on trial). Written by the message.group commands only.
ALTER TABLE message_group ADD COLUMN held_from text CHECK(held_from IN ('trial','active'));
