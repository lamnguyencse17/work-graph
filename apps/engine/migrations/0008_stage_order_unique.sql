-- Two stages could share an order, and every consumer broke the tie on a random id, so the
-- board's lane order changed between loads. Renumber each board's stages in the sequence they
-- already describe, then forbid a shared order outright.
UPDATE nodes
SET "order" = (
  SELECT ranked.position
  FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY board_id
        ORDER BY "order", created_at, id
      ) - 1 AS position
    FROM nodes
    WHERE kind = 'stage'
  ) AS ranked
  WHERE ranked.id = nodes.id
)
WHERE kind = 'stage';
--> statement-breakpoint
CREATE UNIQUE INDEX `nodes_stage_order_unique` ON `nodes` (`board_id`, `order`) WHERE `kind` = 'stage';
