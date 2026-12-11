-- Archived cards move to their board's archived lane.
--
-- Archiving set `workflow_state = 'archived'` but left `stage_node_id` on the lane
-- the card came from, and the board draws cards by their stage. A card archived
-- from Intake therefore stayed in Intake, so the person saw the archive succeed and
-- nothing change — and clicking delete again wrote another archive event. The write
-- path now moves the card; this puts the rows already archived onto the archived
-- lane their board defines.
UPDATE `nodes`
SET `stage_node_id` = (
  SELECT `archived`.`id`
  FROM `nodes` AS `archived`
  WHERE `archived`.`board_id` = `nodes`.`board_id`
    AND `archived`.`kind` = 'stage'
    AND `archived`.`workflow_state` = 'archived'
  ORDER BY `archived`.`order`, `archived`.`id`
  LIMIT 1
)
WHERE `nodes`.`kind` = 'work'
  AND `nodes`.`workflow_state` = 'archived'
  AND EXISTS (
    SELECT 1
    FROM `nodes` AS `archived`
    WHERE `archived`.`board_id` = `nodes`.`board_id`
      AND `archived`.`kind` = 'stage'
      AND `archived`.`workflow_state` = 'archived'
  )
  AND `nodes`.`stage_node_id` IS NOT (
    SELECT `archived`.`id`
    FROM `nodes` AS `archived`
    WHERE `archived`.`board_id` = `nodes`.`board_id`
      AND `archived`.`kind` = 'stage'
      AND `archived`.`workflow_state` = 'archived'
    ORDER BY `archived`.`order`, `archived`.`id`
    LIMIT 1
  );
