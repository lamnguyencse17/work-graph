-- The board is the first level of the decomposition grant.
--
-- A stage's policy carries `allow_decompose`, and a card's own override carries
-- the final word, but there was no level above the stage: a board that wanted its
-- lanes to split needed every lane set by hand, and the stage field had no control
-- on screen at all. This column is the answer a stage left at null inherits, which
-- mirrors how the executor and reviewer defaults already flow from the board down.
ALTER TABLE `boards` ADD `allow_decompose` integer DEFAULT false NOT NULL;
