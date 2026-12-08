CREATE OR REPLACE FUNCTION public.guard_agent_triage_action_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_role TEXT;
  v_request_role TEXT;
  v_can_triage BOOLEAN;
  v_can_assign BOOLEAN;
  v_can_delete_users BOOLEAN;
  v_agent_endpoint BOOLEAN;
  v_cve_identifier TEXT;
BEGIN
  v_request_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', TRUE), ''),
    NULLIF(current_setting('role', TRUE), 'none')
  );

  IF TG_OP = 'UPDATE'
     AND (NEW.cve_id IS DISTINCT FROM OLD.cve_id
       OR NEW.endpoint_id IS DISTINCT FROM OLD.endpoint_id) THEN
    RAISE EXCEPTION 'A triage action cannot be moved to another finding.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.assigned_to IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.users AS assignee
    WHERE assignee.id = NEW.assigned_to
      AND assignee.role IN ('admin', 'analyst')
  ) THEN
    RAISE EXCEPTION 'The assignee must have an eligible application role.'
      USING ERRCODE = '23514';
  END IF;

  IF v_request_role IS DISTINCT FROM 'service_role'
     AND current_user <> 'service_role' THEN
    v_actor_id := public.resolve_authenticated_application_user();

    IF v_actor_id IS NULL THEN
      RAISE EXCEPTION 'A verified application user profile is required.'
        USING ERRCODE = '42501';
    END IF;

    SELECT account.role
      INTO v_actor_role
    FROM public.users AS account
    WHERE account.id = v_actor_id;

    SELECT
      COALESCE(bool_or(permission.permission_id = 'vulnerabilities.triage'), FALSE),
      COALESCE(bool_or(permission.permission_id = 'vulnerabilities.assign'), FALSE),
      COALESCE(bool_or(permission.permission_id = 'users.delete'), FALSE)
      INTO v_can_triage, v_can_assign, v_can_delete_users
    FROM public.role_permissions AS permission
    WHERE permission.role = v_actor_role
      AND permission.granted = TRUE
      AND permission.permission_id IN (
        'vulnerabilities.triage',
        'vulnerabilities.assign',
        'users.delete'
      );

    IF NOT COALESCE(v_can_triage, FALSE)
       OR NOT COALESCE(v_can_assign, FALSE) THEN
      RAISE EXCEPTION 'The signed-in user cannot triage and assign findings.'
        USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'INSERT' AND NEW.triaged_by IS DISTINCT FROM v_actor_id THEN
      RAISE EXCEPTION 'The triaging user must match the signed-in application profile.'
        USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'UPDATE'
       AND NEW.triaged_by IS DISTINCT FROM OLD.triaged_by
       AND NEW.triaged_by IS DISTINCT FROM v_actor_id
       AND (
         v_actor_role <> 'admin'
         OR NOT COALESCE(v_can_delete_users, FALSE)
       ) THEN
      RAISE EXCEPTION 'Only an authorized administrator may reassign triage actions.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT endpoint.metadata->>'collection_source' = 'agent', cve.cve_id
    INTO v_agent_endpoint, v_cve_identifier
  FROM public.endpoints AS endpoint
  JOIN public.cves AS cve ON cve.id = NEW.cve_id
  WHERE endpoint.id = NEW.endpoint_id;

  IF COALESCE(v_agent_endpoint, FALSE) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.vulnerabilities AS finding
      WHERE finding.endpoint_id = NEW.endpoint_id
        AND finding.cve_id = v_cve_identifier
        AND finding.source = 'osv'
    ) THEN
      -- Only privileged assignment removal may bypass a vanished finding.
      IF TG_OP = 'UPDATE'
         AND (v_request_role = 'service_role' OR current_user = 'service_role')
         AND OLD.assigned_to IS NOT NULL AND NEW.assigned_to IS NULL
         AND to_jsonb(NEW) - 'assigned_to' = to_jsonb(OLD) - 'assigned_to' THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'Agent triage actions require a matching OSV finding.'
        USING ERRCODE = '23514';
    END IF;

    UPDATE public.vulnerabilities AS finding
    SET status = NEW.status,
        updated_at = NOW()
    WHERE finding.endpoint_id = NEW.endpoint_id
      AND finding.cve_id = v_cve_identifier
      AND finding.source = 'osv';
  END IF;

  RETURN NEW;
END;
$$;
