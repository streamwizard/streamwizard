-- More than one text for the join, leave and boost message of a streamer's
-- Discord server. The bot picks one each time: the text in the message itself,
-- or one of these, which then takes its place. Empty is what everybody has now.

ALTER TABLE public.discord_server_settings
  ADD COLUMN welcome_texts text[] NOT NULL DEFAULT '{}' CHECK (cardinality(welcome_texts) <= 5 AND octet_length(welcome_texts::text) <= 65536),
  ADD COLUMN leave_texts text[] NOT NULL DEFAULT '{}' CHECK (cardinality(leave_texts) <= 5 AND octet_length(leave_texts::text) <= 65536),
  ADD COLUMN boost_texts text[] NOT NULL DEFAULT '{}' CHECK (cardinality(boost_texts) <= 5 AND octet_length(boost_texts::text) <= 65536);
