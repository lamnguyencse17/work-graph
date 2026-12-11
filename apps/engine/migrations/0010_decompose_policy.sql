-- A card may be decomposed by the run that picks it up, and only when the card
-- or its stage says so. The stage's grant lives in `stage_json.policy` with the
-- rest of its policy; this is the per-node override, and null means "inherit".
--
-- Nullable with no default on purpose: `0` would read as an explicit refusal and
-- stop a stage-level grant from reaching the work that inherits it.
ALTER TABLE `nodes` ADD COLUMN `allow_decompose_override` integer;
