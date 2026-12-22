-- CMS: how posts are read, for the admin list and the editor. SW-689.
--
-- rest-api counts the last 30 days in PostHog once a day and overwrites the
-- row of every post that has ever been on the site; the admin reads only this
-- table. Totals per post: no reader, no account, no day-by-day trail.
CREATE TABLE public.cms_content_stats (
  content_id uuid NOT NULL,
  views integer NOT NULL,
  -- A reader counts once a day per post, however often they open it.
  readers integer NOT NULL,
  -- Of those readers, how many got to 75% of the text or further.
  finished integer NOT NULL,
  -- The median time a reader had it in view. null = no reading time came in.
  read_seconds integer,
  -- The most clicked links in the text: [{ type, target, clicks }], most first.
  top_links jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- When PostHog was asked. A failed run leaves the row, and this, as it was.
  measured_at timestamptz NOT NULL,
  CONSTRAINT cms_content_stats_pkey PRIMARY KEY (content_id),
  CONSTRAINT cms_content_stats_content_id_fkey FOREIGN KEY (content_id) REFERENCES public.cms_content(id) ON DELETE CASCADE,
  CONSTRAINT cms_content_stats_counts_check CHECK (views >= readers AND readers >= finished AND finished >= 0),
  CONSTRAINT cms_content_stats_read_seconds_check CHECK (read_seconds >= 0),
  CONSTRAINT cms_content_stats_top_links_check CHECK (jsonb_typeof(top_links) = 'array')
);

-- Service role only, like the rest of the CMS tables: RLS on, no policies.
ALTER TABLE public.cms_content_stats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_content_stats FROM anon, authenticated;
GRANT ALL ON public.cms_content_stats TO service_role;
