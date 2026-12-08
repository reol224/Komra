CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(12);

INSERT INTO auth.users (id, email, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
VALUES ('aaaaaaaa-1111-4111-8111-111111111200', 'audit-owner@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);
INSERT INTO public.users (id, email, role, organization_id)
SELECT 'bbbbbbbb-1111-4111-8111-111111111200', 'audit-owner@komra.test', 'admin', organization_id
FROM public.legacy_data_organization WHERE singleton;
INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
SELECT 'bbbbbbbb-1111-4111-8111-111111111200', organization_id, 'aaaaaaaa-1111-4111-8111-111111111200'
FROM public.legacy_data_organization WHERE singleton;

SELECT extensions.ok(
  NOT has_function_privilege('anon', 'public.record_failed_signin(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.record_failed_signin(text)', 'EXECUTE'),
  'Clients cannot submit trusted failure records directly');
SELECT extensions.ok(has_function_privilege('service_role', 'public.record_failed_signin(text)', 'EXECUTE'),
  'The service role can record failed sign-ins');
SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.operator_authentication_failures', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.operator_authentication_failures', 'SELECT'),
  'Unattributed failures are operator-only');

SELECT public.record_failed_signin('AUDIT-OWNER@komra.test');
SELECT extensions.ok(
  EXISTS (SELECT 1 FROM public.audit_logs AS audit
    JOIN public.legacy_data_organization AS legacy ON legacy.organization_id = audit.organization_id
    WHERE audit.action = 'USER_LOGIN_FAILED' AND audit.user_email = 'audit-owner@komra.test'
      AND audit.user_id IS NULL AND audit.details->>'attribution' = 'claimed_email'),
  'A verified organization is resolved server-side and the email remains a claim');

UPDATE auth.users SET email = 'updated-auth@komra.test'
WHERE id = 'aaaaaaaa-1111-4111-8111-111111111200';
SELECT public.record_failed_signin('updated-auth@komra.test');
SELECT extensions.ok(
  EXISTS (SELECT 1 FROM public.audit_logs WHERE action = 'USER_LOGIN_FAILED'
    AND user_email = 'updated-auth@komra.test'),
  'A changed confirmed Auth email identifies the organization');
SELECT public.record_failed_signin('audit-owner@komra.test');
SELECT extensions.ok(
  EXISTS (SELECT 1 FROM public.operator_authentication_failures WHERE attempted_email = 'audit-owner@komra.test'),
  'A stale application email does not identify a real account');

INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
VALUES ('aaaaaaaa-1111-4111-8111-111111111201', 'aaaaaaaa-1111-4111-8111-111111111200', 'totp', 'verified', now(), now());
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-1111-4111-8111-111111111200', true);
SELECT set_config('request.jwt.claims', '{"aal":"aal2"}', true);
SET LOCAL ROLE authenticated;
SELECT extensions.throws_ok(
  $$INSERT INTO public.audit_logs (organization_id, user_email, action, resource_type, severity, status)
    VALUES (public.current_organization_id(), 'updated-auth@komra.test', 'USER_LOGIN_FAILED', 'authentication', 'high', 'failure')$$,
  '42501', NULL, 'An authenticated user cannot forge a failed sign-in');
SELECT extensions.lives_ok(
  $$INSERT INTO public.audit_logs (organization_id, user_email, action, resource_type, severity, status)
    VALUES (public.current_organization_id(), 'updated-auth@komra.test', 'OTHER_ACTION', 'authentication', 'low', 'success')$$,
  'Other authorized audit writes remain available');
RESET ROLE;
INSERT INTO public.application_sessions (token_hash, user_id, expires_at)
VALUES (encode(extensions.digest(repeat('z', 43), 'sha256'), 'hex'),
  '11111111-1111-1111-1111-111111111111', now() + interval '15 minutes');
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '{}', true);
SELECT set_config('request.headers', jsonb_build_object('x-komra-demo-session', repeat('z', 43))::text, true);
SET LOCAL ROLE anon;
SELECT extensions.throws_ok(
  $$INSERT INTO public.audit_logs (organization_id, user_email, action, resource_type, severity, status)
    VALUES (public.current_organization_id(), 'admin@komra.security', 'USER_LOGIN_FAILED', 'authentication', 'high', 'failure')$$,
  '42501', NULL, 'A demo client cannot forge a failed sign-in');
RESET ROLE;

SELECT public.record_failed_signin('admin@komra.security');
SELECT extensions.ok(
  EXISTS (SELECT 1 FROM public.audit_logs AS audit
    JOIN public.organizations AS organization ON organization.id = audit.organization_id
    WHERE audit.action = 'USER_LOGIN_FAILED' AND audit.user_email = 'admin@komra.security' AND organization.is_demo),
  'Demo failures are recorded in the demo organization');

SELECT public.record_failed_signin('unknown-audit@komra.test');
SELECT extensions.ok(
  EXISTS (SELECT 1 FROM public.operator_authentication_failures WHERE attempted_email = 'unknown-audit@komra.test')
  AND NOT EXISTS (SELECT 1 FROM public.audit_logs WHERE user_email = 'unknown-audit@komra.test'),
  'Unknown attempts are stored separately without choosing an organization');
SELECT extensions.throws_ok(
  $$SELECT public.record_failed_signin(repeat('a', 321))$$, '22023', NULL,
  'Unbounded attempted emails are rejected');
SELECT * FROM extensions.finish();
ROLLBACK;
