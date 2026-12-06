-- This migration predates isolation for new installations. Existing isolated
-- installations skip it and are handled by the later reconciliation migration.
DO $migration$
BEGIN
  IF to_regclass('public.legacy_data_organization') IS NOT NULL THEN
    RETURN;
  END IF;

  LOCK TABLE public.users, public.triage_actions, public.remediation_plans
    IN SHARE ROW EXCLUSIVE MODE;

  CREATE TABLE public.pre_isolation_demo_references (
    source_table text NOT NULL,
    source_id uuid NOT NULL,
    source_column text NOT NULL,
    original_user_id uuid NOT NULL,
    PRIMARY KEY (source_table, source_id, source_column)
  );
  ALTER TABLE public.pre_isolation_demo_references ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.pre_isolation_demo_references FROM PUBLIC, anon, authenticated, service_role;
  GRANT SELECT ON public.pre_isolation_demo_references TO service_role;

  INSERT INTO public.pre_isolation_demo_references
  SELECT refs.source_table, refs.source_id, refs.source_column, refs.user_id
  FROM (
    SELECT 'triage_actions' AS source_table, id AS source_id, 'assigned_to' AS source_column, assigned_to AS user_id FROM public.triage_actions
    UNION ALL SELECT 'triage_actions', id, 'triaged_by', triaged_by FROM public.triage_actions
    UNION ALL SELECT 'remediation_plans', id, 'assigned_to', assigned_to FROM public.remediation_plans
    UNION ALL SELECT 'remediation_plans', id, 'created_by', created_by FROM public.remediation_plans
  ) AS refs
  JOIN public.users AS account ON account.id = refs.user_id
  WHERE (account.id, account.email) IN (
    ('11111111-1111-1111-1111-111111111111'::uuid, 'admin@komra.security'),
    ('22222222-2222-2222-2222-222222222222'::uuid, 'analyst@komra.security'),
    ('33333333-3333-3333-3333-333333333333'::uuid, 'viewer@komra.security')
  );

  ALTER TABLE public.triage_actions DISABLE TRIGGER guard_agent_triage_action_write;
  UPDATE public.triage_actions AS action
  SET assigned_to = CASE WHEN EXISTS (
        SELECT 1 FROM public.pre_isolation_demo_references AS saved
        WHERE saved.source_table = 'triage_actions' AND saved.source_id = action.id AND saved.source_column = 'assigned_to'
      ) THEN NULL ELSE action.assigned_to END,
      triaged_by = CASE WHEN EXISTS (
        SELECT 1 FROM public.pre_isolation_demo_references AS saved
        WHERE saved.source_table = 'triage_actions' AND saved.source_id = action.id AND saved.source_column = 'triaged_by'
      ) THEN NULL ELSE action.triaged_by END
  WHERE EXISTS (
    SELECT 1 FROM public.pre_isolation_demo_references AS saved
    WHERE saved.source_table = 'triage_actions' AND saved.source_id = action.id
  );
  ALTER TABLE public.triage_actions ENABLE TRIGGER guard_agent_triage_action_write;

  UPDATE public.remediation_plans AS plan
  SET assigned_to = CASE WHEN EXISTS (
        SELECT 1 FROM public.pre_isolation_demo_references AS saved
        WHERE saved.source_table = 'remediation_plans' AND saved.source_id = plan.id AND saved.source_column = 'assigned_to'
      ) THEN NULL ELSE plan.assigned_to END,
      created_by = CASE WHEN EXISTS (
        SELECT 1 FROM public.pre_isolation_demo_references AS saved
        WHERE saved.source_table = 'remediation_plans' AND saved.source_id = plan.id AND saved.source_column = 'created_by'
      ) THEN NULL ELSE plan.created_by END
  WHERE EXISTS (
    SELECT 1 FROM public.pre_isolation_demo_references AS saved
    WHERE saved.source_table = 'remediation_plans' AND saved.source_id = plan.id
  );

  EXECUTE $function$
    CREATE FUNCTION public.prevent_pre_isolation_demo_references()
    RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $body$
    DECLARE
      v_new jsonb := to_jsonb(NEW);
      v_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
      v_column text;
    BEGIN
      FOREACH v_column IN ARRAY TG_ARGV LOOP
        IF v_new->>v_column IS DISTINCT FROM v_old->>v_column
          AND v_new->>v_column IN (
            '11111111-1111-1111-1111-111111111111',
            '22222222-2222-2222-2222-222222222222',
            '33333333-3333-3333-3333-333333333333'
          ) THEN
          RAISE EXCEPTION 'Demo user references are unavailable during organization cutover'
            USING ERRCODE = '23514';
        END IF;
      END LOOP;
      RETURN NEW;
    END;
    $body$
  $function$;
  REVOKE ALL ON FUNCTION public.prevent_pre_isolation_demo_references() FROM PUBLIC, anon, authenticated;
  CREATE TRIGGER prevent_pre_isolation_demo_references
    BEFORE INSERT OR UPDATE ON public.triage_actions
    FOR EACH ROW EXECUTE FUNCTION public.prevent_pre_isolation_demo_references('assigned_to', 'triaged_by');
  CREATE TRIGGER prevent_pre_isolation_demo_references
    BEFORE INSERT OR UPDATE ON public.remediation_plans
    FOR EACH ROW EXECUTE FUNCTION public.prevent_pre_isolation_demo_references('assigned_to', 'created_by');
END;
$migration$;
