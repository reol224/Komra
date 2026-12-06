CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(14);

INSERT INTO auth.users (id, email, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('ac000000-0000-4000-8000-000000000001', 'mfa-admin@example.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('ac000000-0000-4000-8000-000000000002', 'mfa-viewer@example.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);
INSERT INTO public.organizations (id, name) VALUES ('ac000000-0000-4000-8000-000000000003', 'MFA test');
INSERT INTO public.users (id, email, role, organization_id)
VALUES
  ('ac000000-0000-4000-8000-000000000004', 'mfa-admin@example.test', 'admin', 'ac000000-0000-4000-8000-000000000003'),
  ('ac000000-0000-4000-8000-000000000005', 'mfa-viewer@example.test', 'viewer', 'ac000000-0000-4000-8000-000000000003');
INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
VALUES
  ('ac000000-0000-4000-8000-000000000004', 'ac000000-0000-4000-8000-000000000003', 'ac000000-0000-4000-8000-000000000001'),
  ('ac000000-0000-4000-8000-000000000005', 'ac000000-0000-4000-8000-000000000003', 'ac000000-0000-4000-8000-000000000002');
INSERT INTO public.endpoints (id, hostname, os_type, environment, organization_id)
VALUES ('ac000000-0000-4000-8000-000000000006', 'mfa-test', 'Linux', 'testing', 'ac000000-0000-4000-8000-000000000003');

SELECT set_config('request.jwt.claim.sub', 'ac000000-0000-4000-8000-000000000001', true);
SELECT set_config('request.jwt.claims', '{"aal":"aal1"}', true);
SET LOCAL ROLE authenticated;
SELECT extensions.is(public.current_application_user_id(), NULL::uuid, 'Administrator without a factor cannot access organization data');
SELECT extensions.is(public.current_login_profile()->>'id', 'ac000000-0000-4000-8000-000000000004', 'AAL1 can retrieve only its own login profile');
SELECT extensions.is((SELECT count(*) FROM public.endpoints WHERE hostname = 'mfa-test'), 0::bigint, 'RLS blocks AAL1 administrator data access');
SELECT extensions.throws_ok($$SELECT public.record_verified_mfa_enrollment()$$, '42501', NULL, 'AAL1 cannot mark MFA enabled');
SELECT set_config('request.jwt.claims', '{"aal":"aal2"}', true);
SELECT extensions.is(public.current_application_user_id(), NULL::uuid, 'A stale AAL2 token cannot replace a verified factor');
RESET ROLE;

INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
VALUES ('ac000000-0000-4000-8000-000000000007', 'ac000000-0000-4000-8000-000000000001', 'totp', 'verified', now(), now());
SELECT set_config('request.jwt.claims', '{"aal":"aal1"}', true);
SET LOCAL ROLE authenticated;
SELECT extensions.is(public.current_application_user_id(), NULL::uuid, 'An enrolled administrator still needs to complete the challenge');
SELECT set_config('request.jwt.claims', '{"aal":"aal2"}', true);
SELECT extensions.is(public.current_application_user_id(), 'ac000000-0000-4000-8000-000000000004'::uuid, 'A verified AAL2 administrator is authorized');
SELECT extensions.is((SELECT count(*) FROM public.endpoints WHERE hostname = 'mfa-test'), 1::bigint, 'RLS permits the verified AAL2 administrator');
SELECT extensions.lives_ok($$SELECT public.record_verified_mfa_enrollment()$$, 'A verified AAL2 session can synchronize MFA status');
SELECT extensions.ok((SELECT mfa_enabled FROM public.users WHERE id = 'ac000000-0000-4000-8000-000000000004'), 'The profile is updated after verification');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', 'ac000000-0000-4000-8000-000000000002', true);
SELECT set_config('request.jwt.claims', '{"aal":"aal1"}', true);
SET LOCAL ROLE authenticated;
SELECT extensions.is(public.current_application_user_id(), 'ac000000-0000-4000-8000-000000000005'::uuid, 'An unenrolled viewer can access data with AAL1');
RESET ROLE;
INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
VALUES ('ac000000-0000-4000-8000-000000000008', 'ac000000-0000-4000-8000-000000000002', 'totp', 'verified', now(), now());
SET LOCAL ROLE authenticated;
SELECT extensions.is(public.current_application_user_id(), NULL::uuid, 'An enrolled viewer must complete the MFA challenge');
SELECT set_config('request.jwt.claims', '{"aal":"aal2"}', true);
SELECT extensions.is(public.current_application_user_id(), 'ac000000-0000-4000-8000-000000000005'::uuid, 'An enrolled viewer can access data after MFA');
RESET ROLE;
SELECT extensions.ok(NOT has_function_privilege('anon', 'public.current_login_profile()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.record_verified_mfa_enrollment()', 'EXECUTE'),
  'Anonymous clients cannot use the authenticated MFA profile functions');
SELECT * FROM extensions.finish();
ROLLBACK;
