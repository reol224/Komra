CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(17);

DELETE FROM public.legacy_data_owner;
INSERT INTO auth.users (id, email, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('aaaaaaaa-1111-4111-8111-111111111180', 'owner-before@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('aaaaaaaa-2222-4222-8222-222222222280', 'owner-after@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('aaaaaaaa-3333-4333-8333-333333333380', 'owner-conflict@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('aaaaaaaa-4444-4444-8444-444444444480', 'owner-unverified@komra.test', NULL, now(), now(), '{}'::jsonb, '{}'::jsonb);
INSERT INTO public.legacy_data_owner (auth_user_id)
VALUES ('aaaaaaaa-1111-4111-8111-111111111180');
SELECT public.provision_designated_legacy_owner('aaaaaaaa-1111-4111-8111-111111111180');

INSERT INTO public.endpoints (id, hostname, os_type, environment, metadata, organization_id)
SELECT 'dddddddd-1111-4111-8111-111111111180', 'owner-transfer-test', 'Linux', 'testing',
  '{"collection_source":"agent"}'::jsonb, organization_id
FROM public.legacy_data_organization;
INSERT INTO public.cves (id, cve_id, severity, organization_id)
SELECT 'eeeeeeee-1111-4111-8111-111111111180', 'CVE-2099-11180', 'high', organization_id
FROM public.legacy_data_organization;
INSERT INTO public.vulnerabilities (endpoint_id, cve_id, severity, source, organization_id)
SELECT 'dddddddd-1111-4111-8111-111111111180', 'CVE-2099-11180', 'high', 'osv', organization_id
FROM public.legacy_data_organization;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
INSERT INTO public.triage_actions (id, cve_id, endpoint_id, assigned_to, triaged_by, organization_id)
SELECT 'ffffffff-1111-4111-8111-111111111180', 'eeeeeeee-1111-4111-8111-111111111180',
  'dddddddd-1111-4111-8111-111111111180', 'aaaaaaaa-1111-4111-8111-111111111180',
  'aaaaaaaa-1111-4111-8111-111111111180', organization_id
FROM public.legacy_data_organization;
UPDATE public.vulnerabilities SET status = 'resolved'
WHERE endpoint_id = 'dddddddd-1111-4111-8111-111111111180';
UPDATE public.triage_actions SET assigned_to = NULL
WHERE id = 'ffffffff-1111-4111-8111-111111111180';
SELECT extensions.ok(
  (SELECT finding.status = action.status
   FROM public.vulnerabilities AS finding JOIN public.triage_actions AS action
     ON action.endpoint_id = finding.endpoint_id
   WHERE action.id = 'ffffffff-1111-4111-8111-111111111180'),
  'Assignment removal still synchronizes a live finding');
UPDATE public.triage_actions SET assigned_to = 'aaaaaaaa-1111-4111-8111-111111111180'
WHERE id = 'ffffffff-1111-4111-8111-111111111180';
DELETE FROM public.vulnerabilities WHERE endpoint_id = 'dddddddd-1111-4111-8111-111111111180';
SELECT extensions.throws_ok(
  $$UPDATE public.triage_actions SET assigned_to = NULL, notes = 'changed'
    WHERE id = 'ffffffff-1111-4111-8111-111111111180'$$,
  '23514', NULL, 'Assignment removal with another change still requires the OSV finding');
SELECT extensions.throws_ok(
  $$UPDATE public.triage_actions SET assigned_to = 'aaaaaaaa-1111-4111-8111-111111111180'
    WHERE id = 'ffffffff-1111-4111-8111-111111111180'$$,
  '23514', NULL, 'Ordinary assignments still require the OSV finding');
INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
VALUES ('aaaaaaaa-5555-4555-8555-555555555580', 'aaaaaaaa-1111-4111-8111-111111111180',
  'totp', 'verified', now(), now());
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-1111-4111-8111-111111111180', true);
SELECT set_config('request.jwt.claims', '{"aal":"aal2"}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT extensions.throws_ok(
  $$UPDATE public.triage_actions SET assigned_to = NULL
    WHERE id = 'ffffffff-1111-4111-8111-111111111180'$$,
  '23514', NULL, 'Authenticated assignment removal still requires the OSV finding');
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '{}', true);
SELECT set_config('request.jwt.claim.role', '', true);

SELECT extensions.lives_ok(
  $$UPDATE public.legacy_data_owner SET auth_user_id = 'aaaaaaaa-2222-4222-8222-222222222280'$$,
  'A verified owner transfer provisions the replacement');
SELECT extensions.is(
  (SELECT count(*) FROM public.organization_memberships WHERE auth_user_id = 'aaaaaaaa-1111-4111-8111-111111111180'),
  0::bigint, 'The previous owner no longer has a membership');
SELECT extensions.is(
  (SELECT role FROM public.users WHERE id = 'aaaaaaaa-1111-4111-8111-111111111180'),
  'viewer', 'The previous owner no longer has the provisioned administrator role');
SELECT extensions.ok(
  EXISTS (SELECT 1 FROM public.organization_memberships WHERE auth_user_id = 'aaaaaaaa-2222-4222-8222-222222222280')
  AND (SELECT role = 'admin' FROM public.users WHERE id = 'aaaaaaaa-2222-4222-8222-222222222280'),
  'The replacement has legacy organization access');
SELECT extensions.ok(
  (SELECT assigned_to IS NULL AND triaged_by = 'aaaaaaaa-1111-4111-8111-111111111180'
   FROM public.triage_actions WHERE id = 'ffffffff-1111-4111-8111-111111111180'),
  'Transfer clears the assignment but preserves historical attribution');
SELECT set_config('request.jwt.claim.role', 'service_role', true);
INSERT INTO public.vulnerabilities (endpoint_id, cve_id, severity, source, organization_id)
SELECT 'dddddddd-1111-4111-8111-111111111180', 'CVE-2099-11180', 'high', 'osv', organization_id
FROM public.legacy_data_organization;
SELECT extensions.lives_ok(
  $$UPDATE public.triage_actions SET notes = 'updated' WHERE id = 'ffffffff-1111-4111-8111-111111111180'$$,
  'The transferred triage action remains editable');
SELECT set_config('request.jwt.claim.role', '', true);

INSERT INTO public.users (id, email, role, organization_id)
SELECT 'bbbbbbbb-3333-4333-8333-333333333380', 'OWNER-CONFLICT@komra.test', 'viewer', organization_id
FROM public.legacy_data_organization WHERE singleton;
SELECT extensions.throws_ok(
  $$UPDATE public.legacy_data_owner SET auth_user_id = 'aaaaaaaa-3333-4333-8333-333333333380'$$,
  '23505', NULL, 'A conflicting legacy profile is not linked by email');
SELECT extensions.throws_ok(
  $$UPDATE public.legacy_data_owner SET auth_user_id = 'aaaaaaaa-4444-4444-8444-444444444480'$$,
  '23514', NULL, 'An unverified replacement cannot be designated');
SELECT extensions.ok(
  EXISTS (SELECT 1 FROM public.organization_memberships WHERE auth_user_id = 'aaaaaaaa-2222-4222-8222-222222222280'),
  'A failed transfer leaves the current owner access intact');
SELECT extensions.ok(
  has_table_privilege((SELECT proowner::regrole FROM pg_proc WHERE oid = 'public.validate_legacy_data_owner()'::regprocedure),
    'auth.users', 'UPDATE'),
  'The validation function owner can take a row-share lock');

SELECT set_config('request.jwt.claim.role', 'service_role', true);
UPDATE public.triage_actions SET assigned_to = 'aaaaaaaa-2222-4222-8222-222222222280'
WHERE id = 'ffffffff-1111-4111-8111-111111111180';
DELETE FROM public.vulnerabilities WHERE endpoint_id = 'dddddddd-1111-4111-8111-111111111180';
SELECT set_config('request.jwt.claim.role', '', true);
SELECT extensions.lives_ok(
  $$DELETE FROM public.legacy_data_owner$$,
  'Removing the designation succeeds after the OSV finding disappears');
SELECT extensions.is(
  (SELECT count(*) FROM public.organization_memberships WHERE auth_user_id = 'aaaaaaaa-2222-4222-8222-222222222280'),
  0::bigint, 'Removing the designation revokes its membership');
SELECT extensions.ok(
  (SELECT assigned_to IS NULL AND triaged_by = 'aaaaaaaa-1111-4111-8111-111111111180'
   FROM public.triage_actions WHERE id = 'ffffffff-1111-4111-8111-111111111180'),
  'Designation removal clears the orphaned assignment and preserves attribution');
SELECT * FROM extensions.finish();
ROLLBACK;
