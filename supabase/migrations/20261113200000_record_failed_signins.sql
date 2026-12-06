CREATE TABLE public.operator_authentication_failures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempted_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.operator_authentication_failures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operator_authentication_failures FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.operator_authentication_failures TO service_role;

CREATE FUNCTION public.record_failed_signin(p_email text)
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
  WHERE lower(account.email) = v_email
    AND (
      organization.is_demo
      OR (auth_user.email_confirmed_at IS NOT NULL AND lower(auth_user.email) = v_email)
    )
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
REVOKE ALL ON FUNCTION public.record_failed_signin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_failed_signin(text) TO service_role;
