CREATE OR REPLACE FUNCTION public.current_application_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, extensions
AS $$
DECLARE
  v_user_id uuid;
  v_role text;
  v_has_factor boolean;
  v_token text;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT membership.user_id, account.role INTO v_user_id, v_role
    FROM public.organization_memberships AS membership
    JOIN auth.users AS auth_user ON auth_user.id = membership.auth_user_id
    JOIN public.users AS account ON account.id = membership.user_id
      AND account.organization_id = membership.organization_id
    WHERE membership.auth_user_id = auth.uid()
      AND auth_user.email_confirmed_at IS NOT NULL;

    IF v_user_id IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM auth.mfa_factors
      WHERE user_id = auth.uid() AND status = 'verified'
    ) INTO v_has_factor;
    IF (v_role IN ('admin', 'analyst') AND NOT v_has_factor)
      OR ((v_role IN ('admin', 'analyst') OR v_has_factor)
        AND COALESCE(auth.jwt()->>'aal', '') <> 'aal2') THEN
      RETURN NULL;
    END IF;
    RETURN v_user_id;
  END IF;

  v_token := COALESCE(NULLIF(current_setting('request.headers', true), ''), '{}')::jsonb
    ->> 'x-komra-demo-session';
  IF v_token IS NULL OR v_token !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN NULL;
  END IF;

  SELECT session.user_id INTO v_user_id
  FROM public.application_sessions AS session
  JOIN public.organization_memberships AS membership ON membership.user_id = session.user_id
  JOIN public.organizations AS organization ON organization.id = membership.organization_id
  WHERE session.token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex')
    AND session.revoked_at IS NULL
    AND session.expires_at > now()
    AND organization.is_demo;
  RETURN v_user_id;
END;
$$;

-- Only the signed-in user's own profile is visible before the MFA challenge.
CREATE FUNCTION public.current_login_profile()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT jsonb_build_object(
    'id', account.id, 'email', account.email, 'full_name', account.full_name,
    'role', account.role, 'last_activity', account.last_activity,
    'mfa_enabled', EXISTS (
      SELECT 1 FROM auth.mfa_factors
      WHERE user_id = auth_user.id AND status = 'verified'
    )
  )
  FROM public.organization_memberships AS membership
  JOIN auth.users AS auth_user ON auth_user.id = membership.auth_user_id
  JOIN public.users AS account ON account.id = membership.user_id
    AND account.organization_id = membership.organization_id
  WHERE auth_user.id = auth.uid() AND auth_user.email_confirmed_at IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.current_login_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_login_profile() TO authenticated;

CREATE FUNCTION public.record_verified_mfa_enrollment()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_user_id uuid := public.current_application_user_id();
BEGIN
  IF v_user_id IS NULL OR COALESCE(auth.jwt()->>'aal', '') <> 'aal2'
    OR NOT EXISTS (
      SELECT 1 FROM auth.mfa_factors WHERE user_id = auth.uid() AND status = 'verified'
    ) THEN
    RAISE EXCEPTION 'A verified MFA session is required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.users SET mfa_enabled = true
  WHERE id = v_user_id AND organization_id = public.current_organization_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The application profile could not be updated' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.record_verified_mfa_enrollment() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_verified_mfa_enrollment() TO authenticated;
