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
  FOR SHARE OF auth_user, designation;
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

CREATE OR REPLACE FUNCTION public.transfer_legacy_owner_access()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_id uuid;
  v_previous_user_id uuid;
  v_request_role text;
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
    v_request_role := current_setting('request.jwt.claim.role', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    UPDATE public.triage_actions SET assigned_to = NULL
    WHERE organization_id = v_org_id AND assigned_to = v_previous_user_id;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_request_role, ''), true);
    DELETE FROM public.organization_memberships
    WHERE user_id = v_previous_user_id AND auth_user_id = OLD.auth_user_id;
    UPDATE public.users SET role = 'viewer'
    WHERE id = v_previous_user_id AND organization_id = v_org_id;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_failed_signin(p_email text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_org_id uuid;
  v_email text := lower(trim(p_email));
BEGIN
  IF v_email IS NULL OR length(v_email) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION 'Invalid attempted email' USING ERRCODE = '22023';
  END IF;
  SELECT min(membership.organization_id::text)::uuid INTO v_org_id
  FROM public.users AS account
  JOIN public.organization_memberships AS membership ON membership.user_id = account.id
  JOIN public.organizations AS organization ON organization.id = membership.organization_id
  LEFT JOIN auth.users AS auth_user ON auth_user.id = membership.auth_user_id
  WHERE (organization.is_demo AND lower(account.email) = v_email)
     OR (NOT organization.is_demo AND auth_user.email_confirmed_at IS NOT NULL
       AND lower(auth_user.email) = v_email)
  HAVING count(*) = 1;
  IF v_org_id IS NULL THEN
    INSERT INTO public.operator_authentication_failures (attempted_email) VALUES (v_email);
  ELSE
    INSERT INTO public.audit_logs (
      organization_id, user_id, user_email, action, resource_type,
      details, severity, status, metadata
    )
    VALUES (
      v_org_id, NULL, v_email, 'USER_LOGIN_FAILED', 'authentication',
      jsonb_build_object('account_email', v_email, 'attribution', 'claimed_email'),
      'high', 'failure', jsonb_build_object('action_category', 'authentication', 'security_relevant', true)
    );
  END IF;
END;
$$;

CREATE POLICY prevent_client_failed_signin ON public.audit_logs AS RESTRICTIVE
  FOR INSERT TO anon, authenticated
  WITH CHECK (action IS DISTINCT FROM 'USER_LOGIN_FAILED');
