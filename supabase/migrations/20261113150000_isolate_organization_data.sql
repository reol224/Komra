-- Existing records belong to the designated owner's organization, never to the
-- publicly known demo accounts. The owner can be designated after a fresh
-- database is migrated; until then the legacy organization has no Auth member.
CREATE TABLE public.legacy_data_organization (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  organization_id uuid NOT NULL UNIQUE REFERENCES public.organizations(id)
);

ALTER TABLE public.legacy_data_organization ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legacy_data_organization FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.legacy_data_organization TO service_role;

CREATE TABLE public.agent_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
ALTER TABLE public.agent_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_credentials FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.agent_credentials TO service_role;

DO $$
DECLARE
  v_owner_org uuid;
  v_demo_org uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.organizations)
     OR EXISTS (SELECT 1 FROM public.organization_memberships) THEN
    RAISE EXCEPTION 'Existing organizations require an explicit legacy-data migration';
  END IF;

  INSERT INTO public.organizations (name)
  VALUES ('Legacy data') RETURNING id INTO v_owner_org;
  INSERT INTO public.organizations (name, is_demo)
  VALUES ('Demo', true) RETURNING id INTO v_demo_org;
  INSERT INTO public.legacy_data_organization (organization_id)
  VALUES (v_owner_org);

  INSERT INTO public.organization_memberships (user_id, organization_id)
  SELECT id, v_demo_org
  FROM public.users
  WHERE (id, email) IN (
    ('11111111-1111-1111-1111-111111111111'::uuid, 'admin@komra.security'),
    ('22222222-2222-2222-2222-222222222222'::uuid, 'analyst@komra.security'),
    ('33333333-3333-3333-3333-333333333333'::uuid, 'viewer@komra.security')
  );
  IF (SELECT count(*) FROM public.organization_memberships WHERE organization_id = v_demo_org) <> 3 THEN
    RAISE EXCEPTION 'The expected demo profiles are missing or have changed';
  END IF;

  INSERT INTO public.organization_memberships (user_id, organization_id)
  SELECT id, v_owner_org
  FROM public.users
  WHERE id NOT IN (SELECT user_id FROM public.organization_memberships);
END;
$$;

CREATE FUNCTION public.current_application_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, extensions
AS $$
DECLARE
  v_user_id uuid;
  v_token text;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT membership.user_id INTO v_user_id
    FROM public.organization_memberships AS membership
    JOIN auth.users AS auth_user ON auth_user.id = membership.auth_user_id
    WHERE membership.auth_user_id = auth.uid()
      AND auth_user.email_confirmed_at IS NOT NULL;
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

CREATE FUNCTION public.current_organization_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT organization_id
  FROM public.organization_memberships
  WHERE user_id = public.current_application_user_id();
$$;

CREATE FUNCTION public.current_organization_can_write()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = public.current_application_user_id()
      AND role IN ('admin', 'analyst')
  );
$$;

REVOKE ALL ON FUNCTION public.current_application_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_organization_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_organization_can_write() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_application_user_id() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_organization_id() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_organization_can_write() TO anon, authenticated, service_role;

CREATE FUNCTION public.provision_designated_legacy_owner(p_auth_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_email text;
  v_org_id uuid;
BEGIN
  SELECT auth_user.email, legacy.organization_id INTO v_email, v_org_id
  FROM public.legacy_data_owner AS designation
  JOIN auth.users AS auth_user ON auth_user.id = designation.auth_user_id
  CROSS JOIN public.legacy_data_organization AS legacy
  WHERE designation.auth_user_id = p_auth_user_id
    AND auth_user.email IS NOT NULL
    AND auth_user.email_confirmed_at IS NOT NULL;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'A designated, verified legacy owner is required'
      USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE lower(email) = lower(v_email) AND id <> p_auth_user_id
  ) THEN
    RAISE EXCEPTION 'The designated owner email belongs to another application profile'
      USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.organization_memberships
    WHERE (user_id = p_auth_user_id OR auth_user_id = p_auth_user_id)
      AND (user_id <> p_auth_user_id OR organization_id <> v_org_id
        OR (auth_user_id IS NOT NULL AND auth_user_id <> p_auth_user_id))
  ) THEN
    RAISE EXCEPTION 'The designated owner already belongs to another organization'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.users (id, email, full_name, role, organization_id)
  VALUES (p_auth_user_id, v_email, 'Legacy owner', 'admin', v_org_id)
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, role = 'admin'
    WHERE public.users.organization_id = v_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The designated owner profile belongs to another organization'
      USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
  VALUES (p_auth_user_id, v_org_id, p_auth_user_id)
  ON CONFLICT (user_id) DO UPDATE SET auth_user_id = EXCLUDED.auth_user_id;
  RETURN p_auth_user_id;
END;
$$;

CREATE FUNCTION public.bootstrap_designated_legacy_owner()
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT public.provision_designated_legacy_owner(auth.uid());
$$;

REVOKE ALL ON FUNCTION public.provision_designated_legacy_owner(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_designated_legacy_owner(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.bootstrap_designated_legacy_owner() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bootstrap_designated_legacy_owner() TO authenticated;

ALTER TABLE public.triage_actions DISABLE TRIGGER guard_agent_triage_action_write;

DO $$
DECLARE
  v_table text;
  v_owner_org uuid;
BEGIN
  SELECT organization_id INTO STRICT v_owner_org FROM public.legacy_data_organization;

  FOREACH v_table IN ARRAY ARRAY[
    'users', 'endpoints', 'packages', 'cves', 'endpoint_packages',
    'package_vulnerabilities', 'vulnerabilities', 'triage_actions',
    'remediation_plans', 'audit_logs', 'audit_trail', 'collection_jobs',
    'collection_schedules', 'investigation_logs', 'compliance_reports',
    'system_metrics', 'billing_accounts', 'environment_provisioning',
    'push_subscriptions', 'auth_sessions', 'admin_setup'
  ]
  LOOP
    EXECUTE format(
      'ALTER TABLE public.%I ADD COLUMN organization_id uuid REFERENCES public.organizations(id)',
      v_table
    );
    EXECUTE format('UPDATE public.%I SET organization_id = $1 WHERE true', v_table) USING v_owner_org;
    EXECUTE format(
      'ALTER TABLE public.%I ALTER COLUMN organization_id SET DEFAULT public.current_organization_id(), ALTER COLUMN organization_id SET NOT NULL',
      v_table
    );
    EXECUTE format('CREATE INDEX %I ON public.%I (organization_id)', v_table || '_organization_id_idx', v_table);
  END LOOP;

  UPDATE public.users AS account
  SET organization_id = membership.organization_id
  FROM public.organization_memberships AS membership
  WHERE membership.user_id = account.id;
END;
$$;

ALTER TABLE public.triage_actions ENABLE TRIGGER guard_agent_triage_action_write;

DO $$
DECLARE
  v_owner uuid;
BEGIN
  SELECT auth_user_id INTO v_owner FROM public.legacy_data_owner;
  IF v_owner IS NOT NULL THEN
    PERFORM public.provision_designated_legacy_owner(v_owner);
  END IF;
END;
$$;

ALTER TABLE public.endpoints ADD CONSTRAINT endpoints_id_organization_key UNIQUE (id, organization_id);
ALTER TABLE public.packages ADD CONSTRAINT packages_id_organization_key UNIQUE (id, organization_id);
ALTER TABLE public.cves ADD CONSTRAINT cves_id_organization_key UNIQUE (id, organization_id);
ALTER TABLE public.remediation_plans ADD CONSTRAINT remediation_plans_id_organization_key UNIQUE (id, organization_id);
ALTER TABLE public.users ADD CONSTRAINT users_id_organization_key UNIQUE (id, organization_id);
ALTER TABLE public.collection_schedules ADD CONSTRAINT collection_schedules_id_organization_key UNIQUE (id, organization_id);
ALTER TABLE public.billing_accounts ADD CONSTRAINT billing_accounts_id_organization_key UNIQUE (id, organization_id);
ALTER TABLE public.organization_memberships
  DROP CONSTRAINT organization_memberships_user_id_fkey,
  ADD CONSTRAINT organization_memberships_user_id_fkey
  FOREIGN KEY (user_id, organization_id) REFERENCES public.users(id, organization_id) ON DELETE CASCADE;
ALTER TABLE public.push_subscriptions
  ADD COLUMN application_user_id uuid,
  ADD CONSTRAINT push_subscriptions_application_user_organization_fk
    FOREIGN KEY (application_user_id, organization_id) REFERENCES public.users(id, organization_id);
UPDATE public.push_subscriptions SET is_active = false WHERE true;
ALTER TABLE public.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_endpoint_key;
ALTER TABLE public.push_subscriptions
  ADD CONSTRAINT push_subscriptions_organization_user_endpoint_key
  UNIQUE (organization_id, application_user_id, endpoint);

ALTER TABLE public.endpoint_packages
  DROP CONSTRAINT endpoint_packages_endpoint_id_fkey,
  DROP CONSTRAINT endpoint_packages_package_id_fkey,
  ADD CONSTRAINT endpoint_packages_endpoint_id_fkey
    FOREIGN KEY (endpoint_id, organization_id) REFERENCES public.endpoints(id, organization_id) ON DELETE CASCADE,
  ADD CONSTRAINT endpoint_packages_package_id_fkey
    FOREIGN KEY (package_id, organization_id) REFERENCES public.packages(id, organization_id) ON DELETE CASCADE;
ALTER TABLE public.package_vulnerabilities
  DROP CONSTRAINT package_vulnerabilities_package_id_fkey,
  DROP CONSTRAINT package_vulnerabilities_cve_id_fkey,
  ADD CONSTRAINT package_vulnerabilities_package_id_fkey
    FOREIGN KEY (package_id, organization_id) REFERENCES public.packages(id, organization_id) ON DELETE CASCADE,
  ADD CONSTRAINT package_vulnerabilities_cve_id_fkey
    FOREIGN KEY (cve_id, organization_id) REFERENCES public.cves(id, organization_id) ON DELETE CASCADE;
ALTER TABLE public.vulnerabilities
  DROP CONSTRAINT vulnerabilities_endpoint_id_fkey,
  ADD CONSTRAINT vulnerabilities_endpoint_id_fkey
    FOREIGN KEY (endpoint_id, organization_id) REFERENCES public.endpoints(id, organization_id) ON DELETE CASCADE;
ALTER TABLE public.triage_actions
  DROP CONSTRAINT triage_actions_endpoint_id_fkey,
  DROP CONSTRAINT triage_actions_cve_id_fkey,
  DROP CONSTRAINT triage_actions_remediation_plan_id_fkey,
  ADD CONSTRAINT triage_actions_endpoint_id_fkey
    FOREIGN KEY (endpoint_id, organization_id) REFERENCES public.endpoints(id, organization_id) ON DELETE CASCADE,
  ADD CONSTRAINT triage_actions_cve_id_fkey
    FOREIGN KEY (cve_id, organization_id) REFERENCES public.cves(id, organization_id) ON DELETE CASCADE,
  ADD CONSTRAINT triage_actions_remediation_plan_id_fkey
    FOREIGN KEY (remediation_plan_id, organization_id) REFERENCES public.remediation_plans(id, organization_id);
ALTER TABLE public.audit_trail
  DROP CONSTRAINT audit_trail_endpoint_id_fkey,
  ADD CONSTRAINT audit_trail_endpoint_id_fkey
    FOREIGN KEY (endpoint_id, organization_id) REFERENCES public.endpoints(id, organization_id);
ALTER TABLE public.collection_jobs
  DROP CONSTRAINT collection_jobs_schedule_id_fkey,
  ADD CONSTRAINT collection_jobs_schedule_id_fkey
    FOREIGN KEY (schedule_id, organization_id) REFERENCES public.collection_schedules(id, organization_id) ON DELETE CASCADE;
ALTER TABLE public.environment_provisioning
  DROP CONSTRAINT environment_provisioning_billing_account_id_fkey,
  ADD CONSTRAINT environment_provisioning_billing_account_id_fkey
    FOREIGN KEY (billing_account_id, organization_id) REFERENCES public.billing_accounts(id, organization_id) ON DELETE CASCADE;
ALTER TABLE public.admin_setup
  DROP CONSTRAINT admin_setup_billing_account_id_fkey,
  ADD CONSTRAINT admin_setup_billing_account_id_fkey
    FOREIGN KEY (billing_account_id, organization_id) REFERENCES public.billing_accounts(id, organization_id) ON DELETE CASCADE;

ALTER TABLE public.endpoints DROP CONSTRAINT IF EXISTS unique_hostname;
ALTER TABLE public.endpoints ADD CONSTRAINT endpoints_organization_hostname_key UNIQUE (organization_id, hostname);
ALTER TABLE public.packages DROP CONSTRAINT IF EXISTS packages_name_version_package_type_key;
ALTER TABLE public.packages ADD CONSTRAINT packages_organization_identity_key UNIQUE (organization_id, name, version, package_type);
ALTER TABLE public.cves DROP CONSTRAINT IF EXISTS cves_cve_id_key;
ALTER TABLE public.cves ADD CONSTRAINT cves_organization_cve_key UNIQUE (organization_id, cve_id);

CREATE FUNCTION public.prevent_organization_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'Records cannot be moved between organizations' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_organization_change() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'endpoints', 'packages', 'cves', 'endpoint_packages', 'package_vulnerabilities',
    'vulnerabilities', 'remediation_plans', 'audit_trail', 'collection_jobs',
    'collection_schedules', 'investigation_logs', 'compliance_reports', 'system_metrics'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format(
      'CREATE POLICY organization_read ON public.%I FOR SELECT TO anon, authenticated USING (organization_id = (SELECT public.current_organization_id()))',
      v_table
    );
    EXECUTE format(
      'CREATE POLICY organization_insert ON public.%I FOR INSERT TO anon, authenticated WITH CHECK (organization_id = (SELECT public.current_organization_id()) AND (SELECT public.current_organization_can_write()))',
      v_table
    );
    EXECUTE format(
      'CREATE POLICY organization_update ON public.%I FOR UPDATE TO anon, authenticated USING (organization_id = (SELECT public.current_organization_id()) AND (SELECT public.current_organization_can_write())) WITH CHECK (organization_id = (SELECT public.current_organization_id()) AND (SELECT public.current_organization_can_write()))',
      v_table
    );
    EXECUTE format(
      'CREATE POLICY organization_delete ON public.%I FOR DELETE TO anon, authenticated USING (organization_id = (SELECT public.current_organization_id()) AND (SELECT public.current_organization_can_write()))',
      v_table
    );
  END LOOP;

  FOREACH v_table IN ARRAY ARRAY[
    'users', 'endpoints', 'packages', 'cves', 'endpoint_packages', 'package_vulnerabilities',
    'vulnerabilities', 'triage_actions', 'remediation_plans', 'audit_logs', 'audit_trail',
    'collection_jobs', 'collection_schedules', 'investigation_logs', 'compliance_reports',
    'system_metrics', 'billing_accounts', 'environment_provisioning', 'push_subscriptions',
    'auth_sessions', 'admin_setup'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER prevent_organization_change BEFORE UPDATE OF organization_id ON public.%I FOR EACH ROW EXECUTE FUNCTION public.prevent_organization_change()',
      v_table
    );
  END LOOP;
END;
$$;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_read ON public.users FOR SELECT TO anon, authenticated
  USING (organization_id = (SELECT public.current_organization_id()));

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_read ON public.audit_logs FOR SELECT TO anon, authenticated
  USING (organization_id = (SELECT public.current_organization_id()));
CREATE POLICY organization_insert ON public.audit_logs FOR INSERT TO anon, authenticated
  WITH CHECK (
    organization_id = (SELECT public.current_organization_id())
    AND (user_id IS NULL OR user_id = (SELECT public.current_application_user_id()))
  );

CREATE POLICY organization_boundary ON public.triage_actions AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (organization_id = (SELECT public.current_organization_id()))
  WITH CHECK (organization_id = (SELECT public.current_organization_id()));
GRANT SELECT ON public.triage_actions TO anon;
CREATE POLICY demo_organization_triage_read ON public.triage_actions FOR SELECT TO anon
  USING (
    organization_id = (SELECT public.current_organization_id())
    AND EXISTS (
      SELECT 1 FROM public.users AS account
      JOIN public.role_permissions AS permission
        ON permission.role = account.role
       AND permission.permission_id = 'vulnerabilities.triage'
       AND permission.granted
      WHERE account.id = (SELECT public.current_application_user_id())
        AND (triage_actions.assigned_to = account.id OR account.role = 'admin')
    )
  );

CREATE FUNCTION public.guard_organization_user_references()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  v_column text;
  v_user_id uuid;
BEGIN
  FOREACH v_column IN ARRAY TG_ARGV
  LOOP
    IF v_new->>v_column IS NOT NULL AND v_new->>v_column IS DISTINCT FROM v_old->>v_column THEN
      v_user_id := (v_new->>v_column)::uuid;
      IF NOT EXISTS (
        SELECT 1 FROM public.users
        WHERE id = v_user_id AND organization_id = NEW.organization_id
      ) THEN
        RAISE EXCEPTION 'Referenced user must belong to the same organization'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END LOOP;
  IF TG_OP = 'UPDATE' AND NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'Records cannot be moved between organizations'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_organization_user_references() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER guard_organization_user_references
  BEFORE INSERT OR UPDATE ON public.triage_actions
  FOR EACH ROW EXECUTE FUNCTION public.guard_organization_user_references('assigned_to', 'triaged_by');
CREATE TRIGGER guard_organization_user_references
  BEFORE INSERT OR UPDATE ON public.remediation_plans
  FOR EACH ROW EXECUTE FUNCTION public.guard_organization_user_references('assigned_to', 'created_by');

REVOKE ALL ON public.user_passwords FROM PUBLIC, anon, authenticated;

DROP POLICY "Users can manage their own log source preferences" ON public.user_log_source_preferences;
CREATE POLICY own_log_source_preferences ON public.user_log_source_preferences
  FOR ALL TO anon, authenticated
  USING (user_id = (SELECT public.current_application_user_id()))
  WITH CHECK (user_id = (SELECT public.current_application_user_id()));
DROP POLICY "Users can manage their own custom log sources" ON public.user_custom_log_sources;
CREATE POLICY own_custom_log_sources ON public.user_custom_log_sources
  FOR ALL TO anon, authenticated
  USING (user_id = (SELECT public.current_application_user_id()))
  WITH CHECK (user_id = (SELECT public.current_application_user_id()));

-- These tables are reached by service-role APIs or are unavailable until their
-- workflows are rebuilt with tenant-aware authorization.
ALTER TABLE public.billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.environment_provisioning ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, user_id, expires_at, created_at, last_activity, ip_address, user_agent, is_active)
  ON public.auth_sessions TO anon, authenticated;
CREATE POLICY organization_session_read ON public.auth_sessions FOR SELECT TO anon, authenticated
  USING (
    organization_id = (SELECT public.current_organization_id())
    AND (
      user_id = (SELECT public.current_application_user_id())
      OR EXISTS (
        SELECT 1 FROM public.users AS account
        WHERE account.id = (SELECT public.current_application_user_id()) AND account.role = 'admin'
      )
    )
  );

REVOKE ALL ON public.waitlist FROM PUBLIC, anon, authenticated;
ALTER TABLE public.waitlist ENABLE ROW LEVEL SECURITY;
GRANT INSERT ON public.waitlist TO anon, authenticated;
CREATE POLICY waitlist_insert ON public.waitlist FOR INSERT TO anon, authenticated WITH CHECK (true);

CREATE FUNCTION public.waitlist_count()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(*) FROM public.waitlist;
$$;
REVOKE ALL ON FUNCTION public.waitlist_count() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.waitlist_count() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.resolve_authenticated_application_user()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT public.current_application_user_id();
$$;
GRANT EXECUTE ON FUNCTION public.resolve_authenticated_application_user() TO anon, authenticated;

CREATE FUNCTION public.record_organization_user_login()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := public.current_application_user_id();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'A valid application user is required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.users SET last_login = now(), last_activity = now()
  WHERE id = v_user_id AND organization_id = public.current_organization_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The application user could not be updated' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.record_organization_user_login() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_organization_user_login() TO authenticated;

CREATE OR REPLACE FUNCTION public.upsert_local_endpoint(
  p_hostname text,
  p_ip_address inet,
  p_os_type text,
  p_os_version text,
  p_environment text,
  p_last_scan timestamptz,
  p_status text,
  p_metadata jsonb
)
RETURNS SETOF public.endpoints
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.endpoints AS current_endpoint (
    hostname, ip_address, os_type, os_version, environment, last_scan, status, metadata
  )
  VALUES (
    p_hostname, p_ip_address, p_os_type, p_os_version, p_environment,
    p_last_scan, p_status, COALESCE(p_metadata, '{}'::jsonb)
  )
  ON CONFLICT (organization_id, hostname) DO UPDATE
  SET ip_address = EXCLUDED.ip_address,
      os_type = EXCLUDED.os_type,
      os_version = EXCLUDED.os_version,
      environment = EXCLUDED.environment,
      last_scan = EXCLUDED.last_scan,
      status = EXCLUDED.status,
      metadata = COALESCE(current_endpoint.metadata, '{}'::jsonb) || EXCLUDED.metadata
  RETURNING current_endpoint.*;
$$;

CREATE OR REPLACE FUNCTION public.get_authorized_agent_threats(
  p_assignee_id uuid DEFAULT NULL
)
RETURNS SETOF public.triage_actions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := public.current_application_user_id();
  v_org_id uuid := public.current_organization_id();
  v_role text;
  v_target_id uuid;
BEGIN
  SELECT account.role INTO v_role
  FROM public.users AS account
  JOIN public.role_permissions AS permission
    ON permission.role = account.role
   AND permission.permission_id = 'vulnerabilities.triage'
   AND permission.granted
  WHERE account.id = v_user_id AND account.organization_id = v_org_id;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'The signed-in user is not authorized to view assignments'
      USING ERRCODE = '42501';
  END IF;
  IF p_assignee_id IS NOT NULL AND p_assignee_id <> v_user_id AND v_role <> 'admin' THEN
    RAISE EXCEPTION 'Users may only view their own assignments'
      USING ERRCODE = '42501';
  END IF;
  v_target_id := COALESCE(p_assignee_id, v_user_id);

  RETURN QUERY
  SELECT assignment.*
  FROM public.triage_actions AS assignment
  JOIN public.cves AS cve
    ON cve.id = assignment.cve_id AND cve.organization_id = v_org_id
  JOIN public.endpoints AS endpoint
    ON endpoint.id = assignment.endpoint_id AND endpoint.organization_id = v_org_id
  JOIN public.vulnerabilities AS finding
    ON finding.endpoint_id = assignment.endpoint_id
   AND finding.cve_id = cve.cve_id
   AND finding.source = 'osv'
   AND finding.organization_id = v_org_id
  WHERE assignment.organization_id = v_org_id
    AND assignment.assigned_to = v_target_id
    AND endpoint.metadata->>'collection_source' = 'agent'
  ORDER BY assignment.updated_at DESC NULLS LAST, assignment.created_at DESC, assignment.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_agent_threat(
  p_vulnerability_id uuid,
  p_cve_identifier text,
  p_endpoint_id uuid,
  p_assignee_id uuid,
  p_priority text,
  p_notes text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := public.current_application_user_id();
  v_org_id uuid := public.current_organization_id();
  v_email text;
  v_role text;
  v_cve_id uuid;
  v_status text;
BEGIN
  SELECT email, role INTO v_email, v_role
  FROM public.users
  WHERE id = v_user_id AND organization_id = v_org_id;
  IF v_role IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role = v_role AND permission_id = 'vulnerabilities.triage' AND granted
  ) OR NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role = v_role AND permission_id = 'vulnerabilities.assign' AND granted
  ) THEN
    RAISE EXCEPTION 'The signed-in user is not authorized to assign findings'
      USING ERRCODE = '42501';
  END IF;
  IF p_priority IS NULL OR p_priority NOT IN ('critical', 'high', 'medium', 'low') THEN
    RAISE EXCEPTION 'The requested assignment priority is invalid';
  END IF;

  SELECT cve.id, finding.status INTO v_cve_id, v_status
  FROM public.cves AS cve
  JOIN public.vulnerabilities AS finding
    ON finding.cve_id = cve.cve_id AND finding.organization_id = cve.organization_id
  JOIN public.endpoints AS endpoint
    ON endpoint.id = finding.endpoint_id AND endpoint.organization_id = finding.organization_id
  WHERE cve.organization_id = v_org_id
    AND cve.cve_id = p_cve_identifier
    AND finding.id = p_vulnerability_id
    AND finding.endpoint_id = p_endpoint_id
    AND finding.source = 'osv'
    AND endpoint.metadata->>'collection_source' = 'agent'
  FOR UPDATE OF finding;
  IF v_cve_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = p_assignee_id AND organization_id = v_org_id AND role IN ('admin', 'analyst')
  ) THEN
    RAISE EXCEPTION 'The finding, CVE, endpoint, or assignee is invalid';
  END IF;
  IF v_status NOT IN ('open', 'in_progress') THEN
    RAISE EXCEPTION 'The selected finding is no longer active' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.triage_actions (
    organization_id, cve_id, endpoint_id, status, priority, assigned_to, notes, triaged_by, triaged_at
  )
  VALUES (
    v_org_id, v_cve_id, p_endpoint_id, 'in_progress', p_priority, p_assignee_id, p_notes, v_user_id, now()
  )
  ON CONFLICT (cve_id, endpoint_id) DO UPDATE
  SET status = 'in_progress', priority = EXCLUDED.priority, assigned_to = EXCLUDED.assigned_to,
      notes = EXCLUDED.notes, triaged_by = EXCLUDED.triaged_by,
      triaged_at = EXCLUDED.triaged_at, updated_at = now()
  WHERE public.triage_actions.organization_id = v_org_id;

  UPDATE public.vulnerabilities
  SET status = 'in_progress'
  WHERE id = p_vulnerability_id AND organization_id = v_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The assigned finding could not be updated';
  END IF;

  INSERT INTO public.audit_logs (
    organization_id, user_id, user_email, action, resource_type, resource_id, details,
    timestamp, severity, status, metadata
  )
  VALUES (
    v_org_id, v_user_id, v_email, 'THREAT_ASSIGNED', 'vulnerability', p_vulnerability_id::text,
    jsonb_build_object('cve_id', p_cve_identifier, 'endpoint_id', p_endpoint_id,
      'assigned_to', p_assignee_id, 'priority', p_priority),
    now(), 'high', 'success',
    '{"action_category":"threat_management","security_relevant":true,"compliance_relevant":true}'::jsonb
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_authorized_agent_threats(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_agent_threat(uuid, text, uuid, uuid, text, text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.get_app_session_agent_threats(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.assign_agent_threat_with_app_session(text, uuid, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.set_organization_endpoint_log_source(
  p_organization_id uuid,
  p_endpoint_id uuid,
  p_source text,
  p_enabled boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM 1 FROM public.endpoints
  WHERE id = p_endpoint_id AND organization_id = p_organization_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Endpoint not found in organization' USING ERRCODE = '42501';
  END IF;
  PERFORM public.set_endpoint_log_source(p_endpoint_id, p_source, p_enabled);
END;
$$;
REVOKE ALL ON FUNCTION public.set_organization_endpoint_log_source(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_organization_endpoint_log_source(uuid, uuid, text, boolean)
  TO service_role;
