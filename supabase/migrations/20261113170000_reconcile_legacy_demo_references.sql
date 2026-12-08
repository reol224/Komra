-- Preserve the original attribution for operators before clearing references
-- from legacy records to the separately owned demo profiles.
CREATE TABLE public.reconciled_legacy_user_references (
  source_table text NOT NULL CHECK (source_table IN ('triage_actions', 'remediation_plans')),
  source_id uuid NOT NULL,
  source_column text NOT NULL CHECK (source_column IN ('assigned_to', 'triaged_by', 'created_by')),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  original_user_id uuid NOT NULL,
  reconciled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_table, source_id, source_column)
);
ALTER TABLE public.reconciled_legacy_user_references ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reconciled_legacy_user_references FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.reconciled_legacy_user_references TO service_role;

INSERT INTO public.reconciled_legacy_user_references
  (source_table, source_id, source_column, organization_id, original_user_id)
SELECT refs.source_table, refs.source_id, refs.source_column, refs.organization_id, refs.referenced_user_id
FROM (
  SELECT 'triage_actions' AS source_table, id AS source_id, organization_id,
    'assigned_to' AS source_column, assigned_to AS referenced_user_id FROM public.triage_actions
  UNION ALL
  SELECT 'triage_actions', id, organization_id, 'triaged_by', triaged_by FROM public.triage_actions
  UNION ALL
  SELECT 'remediation_plans', id, organization_id, 'assigned_to', assigned_to FROM public.remediation_plans
  UNION ALL
  SELECT 'remediation_plans', id, organization_id, 'created_by', created_by FROM public.remediation_plans
) AS refs
JOIN public.legacy_data_organization AS legacy ON legacy.organization_id = refs.organization_id
JOIN public.users AS account ON account.id = refs.referenced_user_id
JOIN public.organizations AS demo ON demo.id = account.organization_id AND demo.is_demo
WHERE account.organization_id <> refs.organization_id;

ALTER TABLE public.triage_actions DISABLE TRIGGER guard_agent_triage_action_write;
UPDATE public.triage_actions AS action
SET assigned_to = CASE WHEN EXISTS (
      SELECT 1 FROM public.reconciled_legacy_user_references AS saved
      WHERE saved.source_table = 'triage_actions' AND saved.source_id = action.id AND saved.source_column = 'assigned_to'
        AND saved.original_user_id = action.assigned_to
    ) THEN NULL ELSE action.assigned_to END,
    triaged_by = CASE WHEN EXISTS (
      SELECT 1 FROM public.reconciled_legacy_user_references AS saved
      WHERE saved.source_table = 'triage_actions' AND saved.source_id = action.id AND saved.source_column = 'triaged_by'
        AND saved.original_user_id = action.triaged_by
    ) THEN NULL ELSE action.triaged_by END
WHERE EXISTS (
  SELECT 1 FROM public.reconciled_legacy_user_references AS saved
  WHERE saved.source_table = 'triage_actions' AND saved.source_id = action.id
    AND ((saved.source_column = 'assigned_to' AND saved.original_user_id = action.assigned_to)
      OR (saved.source_column = 'triaged_by' AND saved.original_user_id = action.triaged_by))
);
ALTER TABLE public.triage_actions ENABLE TRIGGER guard_agent_triage_action_write;

UPDATE public.remediation_plans AS plan
SET assigned_to = CASE WHEN EXISTS (
      SELECT 1 FROM public.reconciled_legacy_user_references AS saved
      WHERE saved.source_table = 'remediation_plans' AND saved.source_id = plan.id AND saved.source_column = 'assigned_to'
        AND saved.original_user_id = plan.assigned_to
    ) THEN NULL ELSE plan.assigned_to END,
    created_by = CASE WHEN EXISTS (
      SELECT 1 FROM public.reconciled_legacy_user_references AS saved
      WHERE saved.source_table = 'remediation_plans' AND saved.source_id = plan.id AND saved.source_column = 'created_by'
        AND saved.original_user_id = plan.created_by
    ) THEN NULL ELSE plan.created_by END
WHERE EXISTS (
  SELECT 1 FROM public.reconciled_legacy_user_references AS saved
  WHERE saved.source_table = 'remediation_plans' AND saved.source_id = plan.id
    AND ((saved.source_column = 'assigned_to' AND saved.original_user_id = plan.assigned_to)
      OR (saved.source_column = 'created_by' AND saved.original_user_id = plan.created_by))
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (
      SELECT organization_id, assigned_to AS user_id FROM public.triage_actions
      UNION ALL SELECT organization_id, triaged_by FROM public.triage_actions
      UNION ALL SELECT organization_id, assigned_to FROM public.remediation_plans
      UNION ALL SELECT organization_id, created_by FROM public.remediation_plans
    ) AS refs
    JOIN public.users AS account ON account.id = refs.user_id
    WHERE account.organization_id <> refs.organization_id
  ) THEN
    RAISE EXCEPTION 'Cross-organization user references require operator reconciliation';
  END IF;
END;
$$;
