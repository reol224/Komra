CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;
SELECT extensions.plan(8);

INSERT INTO public.users (id, email, role, organization_id)
SELECT 'bb000000-0000-4000-8000-000000000001', 'pre-cutover-test@example.test', 'analyst', organization_id
FROM public.legacy_data_organization;
INSERT INTO public.endpoints (id, hostname, os_type, environment, organization_id)
SELECT 'bb000000-0000-4000-8000-000000000002', 'pre-cutover-test', 'Linux', 'testing', organization_id
FROM public.legacy_data_organization;
INSERT INTO public.cves (id, cve_id, severity, organization_id)
SELECT id, identifier, 'high', legacy.organization_id
FROM public.legacy_data_organization AS legacy
CROSS JOIN (VALUES
  ('bb000000-0000-4000-8000-000000000003'::uuid, 'CVE-2099-32001'),
  ('bb000000-0000-4000-8000-000000000004'::uuid, 'CVE-2099-32002')
) AS fixture(id, identifier);

ALTER TABLE public.triage_actions DISABLE TRIGGER guard_agent_triage_action_write;
ALTER TABLE public.triage_actions DISABLE TRIGGER guard_organization_user_references;
ALTER TABLE public.remediation_plans DISABLE TRIGGER guard_organization_user_references;
INSERT INTO public.triage_actions (id, endpoint_id, cve_id, assigned_to, triaged_by, organization_id)
SELECT id, 'bb000000-0000-4000-8000-000000000002', cve, assignee, assignee, legacy.organization_id
FROM public.legacy_data_organization AS legacy
CROSS JOIN (VALUES
  ('bb000000-0000-4000-8000-000000000005'::uuid, 'bb000000-0000-4000-8000-000000000003'::uuid, '11111111-1111-1111-1111-111111111111'::uuid),
  ('bb000000-0000-4000-8000-000000000006'::uuid, 'bb000000-0000-4000-8000-000000000004'::uuid, 'bb000000-0000-4000-8000-000000000001'::uuid)
) AS fixture(id, cve, assignee);
INSERT INTO public.remediation_plans (id, name, assigned_to, created_by, organization_id)
SELECT 'bb000000-0000-4000-8000-000000000007', 'Pre-cutover test',
  '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', organization_id
FROM public.legacy_data_organization;
ALTER TABLE public.triage_actions ENABLE TRIGGER guard_agent_triage_action_write;

ALTER TABLE public.legacy_data_organization RENAME TO pre_cutover_test_legacy_organization;
\ir ../migrations/20261113145000_reconcile_demo_references_before_cutover.sql

SELECT extensions.is((SELECT count(*) FROM public.pre_isolation_demo_references), 4::bigint,
  'All four demo references are preserved before isolation');
SELECT extensions.ok((SELECT assigned_to IS NULL AND triaged_by IS NULL FROM public.triage_actions WHERE id = 'bb000000-0000-4000-8000-000000000005'),
  'Demo triage references are cleared');
SELECT extensions.ok((SELECT assigned_to IS NULL AND created_by IS NULL FROM public.remediation_plans WHERE id = 'bb000000-0000-4000-8000-000000000007'),
  'Demo remediation references are cleared');
SELECT extensions.ok((SELECT assigned_to = 'bb000000-0000-4000-8000-000000000001' AND triaged_by = assigned_to FROM public.triage_actions WHERE id = 'bb000000-0000-4000-8000-000000000006'),
  'Legacy references remain unchanged');
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT extensions.throws_ok(
  $$UPDATE public.triage_actions SET assigned_to = '11111111-1111-1111-1111-111111111111' WHERE id = 'bb000000-0000-4000-8000-000000000005'$$,
  '23514', 'Demo user references are unavailable during organization cutover',
  'New demo references are blocked before isolation'
);

ALTER TABLE public.pre_cutover_test_legacy_organization RENAME TO legacy_data_organization;
ALTER TABLE public.triage_actions ENABLE TRIGGER guard_organization_user_references;
ALTER TABLE public.remediation_plans ENABLE TRIGGER guard_organization_user_references;
\ir ../migrations/20261113210000_finish_pre_cutover_reconciliation.sql

SELECT extensions.is(
  (SELECT count(*) FROM public.reconciled_legacy_user_references WHERE source_id IN ('bb000000-0000-4000-8000-000000000005', 'bb000000-0000-4000-8000-000000000007')),
  4::bigint, 'The operator archive retains the original references'
);
SELECT extensions.ok(to_regclass('public.pre_isolation_demo_references') IS NULL,
  'The temporary archive is removed');
SELECT extensions.ok(NOT has_table_privilege('authenticated', 'public.reconciled_legacy_user_references', 'SELECT'),
  'The archive is not readable by application clients');
SELECT * FROM extensions.finish();
ROLLBACK;
