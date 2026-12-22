-- CMS images: recognise a file that was uploaded before (SW-682).
--
-- The browser makes the picture ready for the site before it sends it, and that
-- doesn't give the same bytes in every browser. So the fingerprint is the one
-- of the file as it was picked.
--
-- Not unique: "Upload anyway" is allowed, and two admins can upload the same
-- file at the same moment. No index: the table holds hundreds of rows.
-- Not granted to anon or authenticated, like the file name.

ALTER TABLE public.cms_assets
  ADD COLUMN fingerprint text,
  ADD CONSTRAINT cms_assets_fingerprint_check CHECK (fingerprint ~ '^[0-9a-f]{64}$');

COMMENT ON COLUMN public.cms_assets.fingerprint IS
  'SHA-256 of the file as it was picked, in hex. Empty for images from before this column, and it stays empty: '
  'only the version made for the site was kept, so theirs can''t be worked out any more.';
