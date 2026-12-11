-- The lane a run was started from. A follow-up started on a card that sits in
-- Decision is still work, so the card goes to Running while the run executes and
-- comes back to the lane it came from when the run settles. The lane it came from
-- is recorded on the run, because inferring it from the transition history would
-- guess after the fact.
ALTER TABLE `runs` ADD `origin_state` text;
