-- Effort belongs to the role that runs a model, not only to the model: the same
-- model can think harder as an orchestrator than as a worker. Existing profiles
-- keep their per-model level and read as "no role choice", which is the fallthrough.
ALTER TABLE `provider_profiles` ADD `role_efforts_json` text NOT NULL DEFAULT '{"worker":null,"orchestrator":null,"reviewer":null}';
