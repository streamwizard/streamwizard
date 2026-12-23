-- Size limits on content that users, or staff in the CMS, store in a row. Each
-- limit sits at or above what the app's own schema accepts, so a save the app
-- lets through is never refused here. Text is counted in characters and JSON
-- as the length of its text, which is what goes over the wire.
--
-- NOT VALID on every constraint: rows written from now on are checked, rows
-- already stored are not read by this migration.

-- Custom widgets -----------------------------------------------------------------------
-- apps/web-streamwizard/src/schemas/widgets.ts: name 200, description 2000,
-- each source file 500 000 characters, 20 tags of 50 characters. The app
-- counts fields (200) but not their size; one save request carries at most
-- 1 MB, so that is the limit here. Nothing in the app writes preview_url.
ALTER TABLE public.overlay_widgets
  ADD CONSTRAINT overlay_widgets_size_check CHECK (
        char_length(name) <= 200
    AND char_length(description) <= 2000
    AND char_length(html) <= 500000
    AND char_length(js) <= 500000
    AND char_length(extra_css) <= 500000
    AND octet_length(fields::text) <= 1048576
    AND cardinality(tags) <= 20
    AND char_length(array_to_string(tags, '')) <= 1000
    AND (preview_url IS NULL OR char_length(preview_url) <= 2048)
  ) NOT VALID;

-- Clip folders -------------------------------------------------------------------------
-- apps/web-streamwizard/src/schemas/clip-folders.ts: name 255. href is the
-- URL-encoded names from the root folder down, joined with "/"; the app sets
-- no depth, so 8192 characters is this migration's own number.
ALTER TABLE public.clip_folders
  ADD CONSTRAINT clip_folders_size_check CHECK (
        char_length(name) <= 255
    AND char_length(href) <= 8192
  ) NOT VALID;

-- Pending clips ------------------------------------------------------------------------
-- A Twitch clip id is at most 128 characters (TWITCH_CLIP_ID_PATTERN in
-- packages/schemas/src/ids.ts). Nothing in the app writes error_message.
ALTER TABLE public.pending_clips
  ADD CONSTRAINT pending_clips_size_check CHECK (
        char_length(clip_id) <= 200
    AND (error_message IS NULL OR char_length(error_message) <= 2000)
  ) NOT VALID;

-- Linked Discord account -----------------------------------------------------------------
-- link_discord_integration stores the name and avatar URL the caller passes.
-- Discord names are at most 37 characters ("name#1234") and its avatar URLs
-- about 100; the app checks neither.
ALTER TABLE public.integrations_discord
  ADD CONSTRAINT integrations_discord_size_check CHECK (
        char_length(discord_username) <= 100
    AND (avatar IS NULL OR char_length(avatar) <= 500)
  ) NOT VALID;

-- CMS authors --------------------------------------------------------------------------
-- apps/web-admin/src/actions/cms/authors.ts takes links of up to 2048
-- characters and stores one per platform in packages/cms/src/authors.ts
-- (five today), URL-encoded, which can make a link several times longer.
ALTER TABLE public.cms_authors
  ADD CONSTRAINT cms_authors_social_links_size_check CHECK (
    octet_length(social_links::text) <= 131072
  ) NOT VALID;
