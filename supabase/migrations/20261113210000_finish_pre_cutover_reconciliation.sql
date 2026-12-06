DO $$
BEGIN
  IF to_regclass('public.pre_isolation_demo_references') IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.reconciled_legacy_user_references
    (source_table, source_id, source_column, organization_id, original_user_id)
  SELECT saved.source_table, saved.source_id, saved.source_column,
    legacy.organization_id, saved.original_user_id
  FROM public.pre_isolation_demo_references AS saved
  CROSS JOIN public.legacy_data_organization AS legacy;

  DROP TRIGGER prevent_pre_isolation_demo_references ON public.triage_actions;
  DROP TRIGGER prevent_pre_isolation_demo_references ON public.remediation_plans;
  DROP FUNCTION public.prevent_pre_isolation_demo_references();
  DROP TABLE public.pre_isolation_demo_references;
END;
$$;
