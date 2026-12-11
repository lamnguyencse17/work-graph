# A column is a stage Node, not a separate entity

**Status:** Accepted

Work Graph will persist one `Node` aggregate. A stage is a node with `kind = "stage"` and owns the policy, guide, ordering, and executor/reviewer defaults previously stored on `Column`. The board's columns are a projection over stage nodes. A work node uses `kind = "work"`, points at its owning stage through `stage_node_id`, and may leave that field null when it is an interstitial node between stages. During migration, `column_id` and `/api/columns` remain compatibility aliases.

We rejected keeping `Column` as a second table because it duplicates policy, identity, and versioning, and it cannot represent a plain node between two stages without inventing another column. We also rejected making every work node a stage because stage policy would be copied onto each card. The consequence is an expand/backfill/project/contract migration and a temporary compatibility surface.
