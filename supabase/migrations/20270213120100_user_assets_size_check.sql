-- A media library row always has a size above zero: the upload form refuses an
-- empty file and reserve_user_asset refuses a size of zero or less. The column
-- itself now says so too (its default is still 0, so a row written without a
-- size is refused).
--
-- NOT VALID: rows written from now on are checked, rows already stored are not
-- read. Nothing updates a stored row's size.

ALTER TABLE public.user_assets DROP CONSTRAINT IF EXISTS user_assets_size_bytes_check;
ALTER TABLE public.user_assets
  ADD CONSTRAINT user_assets_size_bytes_check CHECK (size_bytes > 0) NOT VALID;
