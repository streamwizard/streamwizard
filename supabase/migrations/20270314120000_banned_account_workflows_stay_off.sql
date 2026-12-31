-- A ban switches an account's workflows off. This keeps them off while the ban
-- stands, whoever saves the workflow: no switching one on, and no new one that
-- is on.
SET lock_timeout = '10s';

CREATE FUNCTION public.refuse_workflow_of_banned_account()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users a WHERE a.id = NEW.user_id AND a.banned_until > now()) THEN
    RAISE EXCEPTION 'account is banned' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.refuse_workflow_of_banned_account() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER workflows_not_while_banned
  BEFORE INSERT OR UPDATE OF enabled ON public.workflows
  FOR EACH ROW WHEN (NEW.enabled)
  EXECUTE FUNCTION public.refuse_workflow_of_banned_account();

RESET lock_timeout;
