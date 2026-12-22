-- Members can stop activity tracking and erase what was counted about them
-- (GDPR Art. 17 and 21). The bot erases a member's activity when they leave
-- the server or run /privacy delete; /privacy delete also opts them out, so
-- nothing new is counted until they run /privacy resume.

-- ---------------------------------------------------------------------------
-- Members who opted out of activity tracking in a guild. The row is kept when
-- they leave, so a member who rejoins stays opted out. Service-role only (the
-- bot): RLS on, no policies, nothing for anon or authenticated.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.discord_activity_opt_outs (
    guild_id text NOT NULL,
    user_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT discord_activity_opt_outs_pkey PRIMARY KEY (guild_id, user_id)
);

ALTER TABLE public.discord_activity_opt_outs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.discord_activity_opt_outs FROM anon, authenticated;
GRANT ALL ON TABLE public.discord_activity_opt_outs TO service_role;

-- ---------------------------------------------------------------------------
-- Erases a member's activity in one guild: daily counters, voice sessions and
-- their join-number row. With p_opt_out the member is also opted out, in the
-- same transaction, so no write can slip in between.
-- SECURITY INVOKER: only the service role (the bot) may call it.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_discord_member_activity(
    p_guild_id text,
    p_user_id text,
    p_opt_out boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF p_opt_out THEN
        INSERT INTO public.discord_activity_opt_outs (guild_id, user_id)
        VALUES (p_guild_id, p_user_id)
        ON CONFLICT (guild_id, user_id) DO NOTHING;
    END IF;

    DELETE FROM public.discord_daily_activity WHERE guild_id = p_guild_id AND user_id = p_user_id;
    DELETE FROM public.discord_voice_sessions WHERE guild_id = p_guild_id AND user_id = p_user_id;
    DELETE FROM public.discord_guild_members WHERE guild_id = p_guild_id AND user_id = p_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_discord_member_activity(text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_discord_member_activity(text, text, boolean) TO service_role;

-- ---------------------------------------------------------------------------
-- increment_daily_activity now ignores opted-out members. The bot already
-- skips them; this covers a write that was in flight when they opted out.
-- Body from 20260620000000_discord_activity_tracking.sql plus the opt-out check.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.increment_daily_activity(
    p_guild_id text,
    p_user_id text,
    p_date date,
    p_messages integer,
    p_reactions_added integer,
    p_reactions_received integer,
    p_voice_seconds integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.discord_activity_opt_outs o
        WHERE o.guild_id = p_guild_id AND o.user_id = p_user_id
    ) THEN
        RETURN;
    END IF;

    INSERT INTO public.discord_daily_activity AS d (
        guild_id, user_id, activity_date,
        messages_sent, reactions_added, reactions_received, voice_seconds
    )
    VALUES (
        p_guild_id, p_user_id, p_date,
        p_messages, p_reactions_added, p_reactions_received, p_voice_seconds
    )
    ON CONFLICT (guild_id, user_id, activity_date) DO UPDATE SET
        messages_sent      = d.messages_sent      + excluded.messages_sent,
        reactions_added    = d.reactions_added    + excluded.reactions_added,
        reactions_received = d.reactions_received + excluded.reactions_received,
        voice_seconds      = d.voice_seconds      + excluded.voice_seconds;
END;
$$;
