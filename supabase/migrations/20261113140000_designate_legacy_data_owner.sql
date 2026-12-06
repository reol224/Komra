CREATE TABLE public.legacy_data_owner (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  auth_user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE RESTRICT,
  designated_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION public.validate_legacy_data_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM auth.users
    WHERE id = NEW.auth_user_id AND email IS NOT NULL AND email_confirmed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The designated owner must have a verified email'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_legacy_data_owner() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER validate_legacy_data_owner
  BEFORE INSERT OR UPDATE OF auth_user_id ON public.legacy_data_owner
  FOR EACH ROW EXECUTE FUNCTION public.validate_legacy_data_owner();

ALTER TABLE public.legacy_data_owner ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legacy_data_owner FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.legacy_data_owner TO service_role;
