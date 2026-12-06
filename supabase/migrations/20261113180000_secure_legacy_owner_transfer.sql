CREATE OR REPLACE FUNCTION public.validate_legacy_data_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_email text;
BEGIN
  SELECT email INTO v_email
  FROM auth.users
  WHERE id = NEW.auth_user_id AND email IS NOT NULL AND email_confirmed_at IS NOT NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The designated owner must have a verified email'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE lower(email) = lower(v_email) AND id <> NEW.auth_user_id
  ) THEN
    RAISE EXCEPTION 'The designated owner email belongs to another application profile'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.transfer_legacy_owner_access()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_id uuid;
  v_previous_user_id uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.auth_user_id IS NOT DISTINCT FROM OLD.auth_user_id THEN
    RETURN NEW;
  END IF;
  SELECT organization_id INTO STRICT v_org_id FROM public.legacy_data_organization;

  IF TG_OP = 'UPDATE' THEN
    PERFORM public.provision_designated_legacy_owner(NEW.auth_user_id);
  END IF;

  SELECT user_id INTO v_previous_user_id
  FROM public.organization_memberships
  WHERE auth_user_id = OLD.auth_user_id AND organization_id = v_org_id
  FOR UPDATE;
  IF v_previous_user_id IS NOT NULL THEN
    DELETE FROM public.organization_memberships
    WHERE user_id = v_previous_user_id AND auth_user_id = OLD.auth_user_id;
    UPDATE public.users SET role = 'viewer'
    WHERE id = v_previous_user_id AND organization_id = v_org_id;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE ALL ON FUNCTION public.transfer_legacy_owner_access() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER transfer_legacy_owner_access
  AFTER UPDATE OF auth_user_id OR DELETE ON public.legacy_data_owner
  FOR EACH ROW EXECUTE FUNCTION public.transfer_legacy_owner_access();
