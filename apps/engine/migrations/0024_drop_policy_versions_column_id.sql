-- `policy_versions` recorded each policy under two names for the same stage: the
-- `stage_node_id` it configures and the `column_id` the retired column table used
-- to own. The stage id is the only one anything still reads, so the mirror goes.
--
-- Dropping the column is safe on existing data: every row written since stages took
-- ownership already carried its stage id in `stage_node_id`, and the partial unique
-- index that scopes a version is built on that column, not on this one.
ALTER TABLE `policy_versions` DROP COLUMN `column_id`;
