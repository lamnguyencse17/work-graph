-- The run a question was handed to when the snapshot could not answer it.
ALTER TABLE node_questions ADD COLUMN escalated_run_id integer;
