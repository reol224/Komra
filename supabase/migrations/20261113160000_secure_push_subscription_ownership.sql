-- Existing duplicate endpoints cannot be attributed safely. Require their
-- owners to re-enable notifications rather than choosing an organization.
UPDATE public.push_subscriptions
SET is_active = false
WHERE endpoint IN (
  SELECT endpoint
  FROM public.push_subscriptions
  WHERE is_active
  GROUP BY endpoint
  HAVING count(*) > 1
);

CREATE UNIQUE INDEX push_subscriptions_one_active_endpoint
  ON public.push_subscriptions (endpoint)
  WHERE is_active;

CREATE FUNCTION public.activate_organization_push_subscription(
  p_organization_id uuid,
  p_user_id uuid,
  p_endpoint text,
  p_p256dh_key text,
  p_auth_key text,
  p_user_agent text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_memberships
    WHERE organization_id = p_organization_id AND user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'User is not a member of the organization' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_endpoint, 0));
  UPDATE public.push_subscriptions
  SET is_active = false, updated_at = now()
  WHERE endpoint = p_endpoint AND is_active
    AND (organization_id, application_user_id) IS DISTINCT FROM (p_organization_id, p_user_id);

  INSERT INTO public.push_subscriptions (
    organization_id, application_user_id, endpoint, p256dh_key, auth_key, user_agent, is_active
  )
  VALUES (p_organization_id, p_user_id, p_endpoint, p_p256dh_key, p_auth_key, p_user_agent, true)
  ON CONFLICT (organization_id, application_user_id, endpoint)
  DO UPDATE SET p256dh_key = EXCLUDED.p256dh_key, auth_key = EXCLUDED.auth_key,
    user_agent = EXCLUDED.user_agent, is_active = true, updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.activate_organization_push_subscription(uuid, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_organization_push_subscription(uuid, uuid, text, text, text, text)
  TO service_role;
