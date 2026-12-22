-- CMS images: keep the name a file had on the admin's computer (SW-670).
--
-- The media library and the image picker search it, together with the alt
-- text. Until now they searched the key, which also holds a folder, a date and
-- an id. The key itself doesn't change.
--
-- Not granted to anon or authenticated: file names are for admins only.

ALTER TABLE public.cms_assets
  ADD COLUMN original_name text,
  ADD CONSTRAINT cms_assets_original_name_check CHECK (char_length(original_name) BETWEEN 1 AND 255);

COMMENT ON COLUMN public.cms_assets.original_name IS
  'The file name as uploaded. For images from before this column: the last part of the key.';

UPDATE public.cms_assets SET original_name = regexp_replace(key, '^.*/', '')
WHERE original_name IS NULL AND key !~ '/$';
