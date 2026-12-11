-- The files a person attached to a question, as they were stored.
ALTER TABLE node_questions ADD COLUMN attachments_json text;
