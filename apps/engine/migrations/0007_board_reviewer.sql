ALTER TABLE `boards` ADD `default_reviewer_profile_id` text REFERENCES provider_profiles(id) ON DELETE SET NULL;
