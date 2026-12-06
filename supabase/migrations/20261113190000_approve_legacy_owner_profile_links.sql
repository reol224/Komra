CREATE TABLE public.legacy_owner_profile_approvals (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  approved_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.legacy_owner_profile_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legacy_owner_profile_approvals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE ON public.legacy_owner_profile_approvals TO service_role;

CREATE FUNCTION public.approve_legacy_owner_profile(p_auth_user_id uuid, p_profile_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_auth_email text;
  v_profile_email text;
  v_org_id uuid;
  v_profile_org_id uuid;
BEGIN
  SELECT email INTO v_auth_email FROM auth.users
  WHERE id = p_auth_user_id AND email IS NOT NULL AND email_confirmed_at IS NOT NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A verified authentication identity is required' USING ERRCODE = '42501';
  END IF;
  SELECT organization_id INTO STRICT v_org_id FROM public.legacy_data_organization;
  SELECT email, organization_id INTO v_profile_email, v_profile_org_id
  FROM public.users WHERE id = p_profile_id FOR UPDATE;
  IF NOT FOUND OR v_profile_org_id <> v_org_id OR lower(v_profile_email) <> lower(v_auth_email) THEN
    RAISE EXCEPTION 'The legacy profile and verified email must match' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.organization_memberships
    WHERE (user_id = p_profile_id OR auth_user_id = p_auth_user_id)
      AND (user_id <> p_profile_id OR organization_id <> v_org_id
        OR (auth_user_id IS NOT NULL AND auth_user_id <> p_auth_user_id))
  ) THEN
    RAISE EXCEPTION 'The profile or authentication identity is already linked elsewhere' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.legacy_owner_profile_approvals (auth_user_id, profile_id)
  VALUES (p_auth_user_id, p_profile_id);
END;
$$;
REVOKE ALL ON FUNCTION public.approve_legacy_owner_profile(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_legacy_owner_profile(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.validate_legacy_data_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_email text;
  v_profile_id uuid;
BEGIN
  SELECT email INTO v_email FROM auth.users
  WHERE id = NEW.auth_user_id AND email IS NOT NULL AND email_confirmed_at IS NOT NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The designated owner must have a verified email' USING ERRCODE = '23514';
  END IF;
  SELECT profile_id INTO v_profile_id FROM public.legacy_owner_profile_approvals
  WHERE auth_user_id = NEW.auth_user_id FOR SHARE;
  IF v_profile_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.users AS account
    JOIN public.legacy_data_organization AS legacy ON legacy.organization_id = account.organization_id
    WHERE account.id = v_profile_id AND lower(account.email) = lower(v_email)
  ) THEN
    RAISE EXCEPTION 'The approved legacy profile no longer matches the verified identity'
      USING ERRCODE = '23505';
  END IF;
  v_profile_id := COALESCE(v_profile_id, NEW.auth_user_id);
  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE lower(email) = lower(v_email) AND id <> v_profile_id
  ) THEN
    RAISE EXCEPTION 'The designated owner email belongs to another application profile'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.provision_designated_legacy_owner(p_auth_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_email text;
  v_org_id uuid;
  v_profile_id uuid;
  v_approved_profile_id uuid;
BEGIN
  SELECT auth_user.email, legacy.organization_id INTO v_email, v_org_id
  FROM public.legacy_data_owner AS designation
  JOIN auth.users AS auth_user ON auth_user.id = designation.auth_user_id
  CROSS JOIN public.legacy_data_organization AS legacy
  WHERE designation.auth_user_id = p_auth_user_id
    AND auth_user.email IS NOT NULL AND auth_user.email_confirmed_at IS NOT NULL
  FOR SHARE OF auth_user;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'A designated, verified legacy owner is required' USING ERRCODE = '42501';
  END IF;

  SELECT profile_id INTO v_approved_profile_id FROM public.legacy_owner_profile_approvals
  WHERE auth_user_id = p_auth_user_id FOR SHARE;
  v_profile_id := COALESCE(v_approved_profile_id, p_auth_user_id);
  IF v_approved_profile_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = v_profile_id AND organization_id = v_org_id AND lower(email) = lower(v_email)
  ) THEN
    RAISE EXCEPTION 'The approved legacy profile no longer matches the verified identity' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.users WHERE lower(email) = lower(v_email) AND id <> v_profile_id
  ) THEN
    RAISE EXCEPTION 'The designated owner email belongs to another application profile' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.organization_memberships
    WHERE (user_id = v_profile_id OR auth_user_id = p_auth_user_id)
      AND (user_id <> v_profile_id OR organization_id <> v_org_id
        OR (auth_user_id IS NOT NULL AND auth_user_id <> p_auth_user_id))
  ) THEN
    RAISE EXCEPTION 'The designated owner already belongs to another organization' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.users (id, email, full_name, role, organization_id)
  VALUES (v_profile_id, v_email, 'Legacy owner', 'admin', v_org_id)
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, role = 'admin'
    WHERE public.users.organization_id = v_org_id
      AND (v_approved_profile_id IS NULL OR lower(public.users.email) = lower(v_email));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The designated owner profile belongs to another organization' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
  VALUES (v_profile_id, v_org_id, p_auth_user_id)
  ON CONFLICT (user_id) DO UPDATE SET auth_user_id = EXCLUDED.auth_user_id
    WHERE public.organization_memberships.organization_id = v_org_id
      AND (public.organization_memberships.auth_user_id IS NULL
        OR public.organization_memberships.auth_user_id = p_auth_user_id);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The designated owner profile is already linked elsewhere' USING ERRCODE = '23505';
  END IF;
  RETURN v_profile_id;
END;
$$;
