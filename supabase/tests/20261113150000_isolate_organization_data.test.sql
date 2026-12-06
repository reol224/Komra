CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;
SELECT extensions.plan(28);

INSERT INTO auth.users (id, email, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('aaaaaaaa-1111-4111-8111-111111111111', 'tenant-owner-isolation@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('aaaaaaaa-2222-4222-8222-222222222222', 'other-tenant-isolation@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);
INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
VALUES
  ('aaaaaaaa-1111-4111-8111-111111111112', 'aaaaaaaa-1111-4111-8111-111111111111', 'totp', 'verified', now(), now()),
  ('aaaaaaaa-2222-4222-8222-222222222223', 'aaaaaaaa-2222-4222-8222-222222222222', 'totp', 'verified', now(), now());
SELECT set_config('request.jwt.claims', '{"aal":"aal2"}', true);

DELETE FROM public.legacy_data_owner;
INSERT INTO public.legacy_data_owner (auth_user_id)
VALUES ('aaaaaaaa-1111-4111-8111-111111111111');

INSERT INTO public.organizations (id, name)
VALUES ('bbbbbbbb-2222-4222-8222-222222222222', 'Isolation test organization');
INSERT INTO public.users (id, email, role, organization_id)
VALUES (
  'cccccccc-2222-4222-8222-222222222222', 'other-tenant-isolation@komra.test', 'admin',
  'bbbbbbbb-2222-4222-8222-222222222222'
);
INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
VALUES (
  'cccccccc-2222-4222-8222-222222222222', 'bbbbbbbb-2222-4222-8222-222222222222',
  'aaaaaaaa-2222-4222-8222-222222222222'
);

INSERT INTO public.application_sessions (token_hash, user_id, expires_at)
VALUES (
  encode(extensions.digest(repeat('a', 43), 'sha256'), 'hex'),
  '11111111-1111-1111-1111-111111111111',
  now() + interval '15 minutes'
);

SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-2222-4222-8222-222222222222', true);
SET LOCAL ROLE authenticated;
SELECT extensions.throws_ok(
  $$SELECT public.bootstrap_designated_legacy_owner()$$,
  '42501', NULL, 'An unrelated verified Auth user cannot claim legacy data'
);
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-1111-4111-8111-111111111111', true);
INSERT INTO public.users (id, email, role, organization_id)
VALUES (
  'cccccccc-1111-4111-8111-111111111111', 'TENANT-OWNER-ISOLATION@komra.test', 'admin',
  'bbbbbbbb-2222-4222-8222-222222222222'
);
SET LOCAL ROLE authenticated;
SELECT extensions.throws_ok(
  $$SELECT public.bootstrap_designated_legacy_owner()$$,
  '23505', NULL, 'Owner bootstrap rejects an email belonging to another profile'
);
RESET ROLE;
DELETE FROM public.users WHERE id = 'cccccccc-1111-4111-8111-111111111111';

INSERT INTO public.users (id, email, role, organization_id)
VALUES (
  'cccccccc-1111-4111-8111-111111111111', 'membership-conflict@komra.test', 'admin',
  'bbbbbbbb-2222-4222-8222-222222222222'
);
INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
VALUES (
  'cccccccc-1111-4111-8111-111111111111', 'bbbbbbbb-2222-4222-8222-222222222222',
  'aaaaaaaa-1111-4111-8111-111111111111'
);
SET LOCAL ROLE authenticated;
SELECT extensions.throws_ok(
  $$SELECT public.bootstrap_designated_legacy_owner()$$,
  '23505', NULL, 'Owner bootstrap rejects an existing membership in another organization'
);
RESET ROLE;
DELETE FROM public.organization_memberships WHERE user_id = 'cccccccc-1111-4111-8111-111111111111';
DELETE FROM public.users WHERE id = 'cccccccc-1111-4111-8111-111111111111';

UPDATE auth.users SET email_confirmed_at = NULL WHERE id = 'aaaaaaaa-1111-4111-8111-111111111111';
SET LOCAL ROLE authenticated;
SELECT extensions.throws_ok(
  $$SELECT public.bootstrap_designated_legacy_owner()$$,
  '42501', NULL, 'Owner bootstrap rejects an unverified designated account'
);
RESET ROLE;
UPDATE auth.users SET email_confirmed_at = now() WHERE id = 'aaaaaaaa-1111-4111-8111-111111111111';

SET LOCAL ROLE authenticated;
SELECT extensions.is(
  public.bootstrap_designated_legacy_owner(),
  'aaaaaaaa-1111-4111-8111-111111111111'::uuid,
  'The designated verified owner can bootstrap their profile'
);
SELECT extensions.is(
  public.bootstrap_designated_legacy_owner(),
  'aaaaaaaa-1111-4111-8111-111111111111'::uuid,
  'Owner bootstrap is idempotent'
);
SELECT extensions.ok(
  (SELECT count(*) FROM public.endpoints) > 0,
  'The designated owner can read existing endpoints'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.users WHERE email = 'admin@komra.security'),
  0::bigint, 'The owner cannot read demo profiles'
);

INSERT INTO public.endpoints (id, hostname, os_type, environment)
VALUES ('dddddddd-1111-4111-8111-111111111111', 'tenant-isolation-host', 'Ubuntu', 'testing');
UPDATE public.endpoints SET metadata = '{"collection_source":"agent"}'
WHERE id = 'dddddddd-1111-4111-8111-111111111111';
INSERT INTO public.cves (id, cve_id, severity)
VALUES ('eeeeeeee-2222-4222-8222-222222222222', 'CVE-2099-1234', 'high');
INSERT INTO public.vulnerabilities (id, endpoint_id, cve_id, severity, source)
VALUES (
  'ffffffff-1111-4111-8111-111111111111',
  'dddddddd-1111-4111-8111-111111111111', 'CVE-2099-1234', 'high', 'osv'
);
SELECT extensions.throws_ok(
  $$SELECT public.assign_agent_threat(
    'ffffffff-1111-4111-8111-111111111111', 'CVE-2099-1234',
    'dddddddd-1111-4111-8111-111111111111',
    'cccccccc-2222-4222-8222-222222222222', 'high', ''
  )$$,
  'P0001', NULL, 'An assignment cannot name an assignee from another organization'
);
SELECT extensions.lives_ok(
  $$SELECT public.assign_agent_threat(
    'ffffffff-1111-4111-8111-111111111111', 'CVE-2099-1234',
    'dddddddd-1111-4111-8111-111111111111',
    'aaaaaaaa-1111-4111-8111-111111111111', 'high', ''
  )$$,
  'An owner can assign an organization finding to an organization user'
);
SELECT extensions.throws_ok(
  $$INSERT INTO public.endpoints (hostname, os_type, environment, organization_id)
    VALUES ('forged-organization', 'Ubuntu', 'testing', 'bbbbbbbb-2222-4222-8222-222222222222')$$,
  '42501', NULL, 'The owner cannot insert into another organization'
);

SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-2222-4222-8222-222222222222', true);
SELECT extensions.is(
  (SELECT count(*) FROM public.endpoints WHERE hostname = 'tenant-isolation-host'),
  0::bigint, 'A different organization cannot read the owner endpoint'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.get_authorized_agent_threats('aaaaaaaa-1111-4111-8111-111111111111')),
  0::bigint, 'An administrator cannot read assignments from another organization'
);
SELECT extensions.throws_ok(
  $$SELECT public.assign_agent_threat(
    'ffffffff-1111-4111-8111-111111111111', 'CVE-2099-1234',
    'dddddddd-1111-4111-8111-111111111111',
    'cccccccc-2222-4222-8222-222222222222', 'high', ''
  )$$,
  'P0001', NULL, 'An administrator cannot assign another organization''s finding'
);
INSERT INTO public.endpoints (id, hostname, os_type, environment)
VALUES ('dddddddd-2222-4222-8222-222222222222', 'tenant-isolation-host', 'Ubuntu', 'testing');
SELECT extensions.is(
  (SELECT count(*) FROM public.endpoints WHERE hostname = 'tenant-isolation-host'),
  1::bigint, 'Different organizations can use the same hostname'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.endpoints WHERE id = 'dddddddd-1111-4111-8111-111111111111'),
  0::bigint, 'The second organization only sees its own matching hostname'
);
WITH changed AS (
  UPDATE public.endpoints SET status = 'critical'
  WHERE id = 'dddddddd-1111-4111-8111-111111111111' RETURNING id
)
SELECT extensions.is((SELECT count(*) FROM changed), 0::bigint,
  'A different organization cannot update the owner endpoint');
WITH changed AS (
  UPDATE public.endpoints SET status = 'healthy'
  WHERE id = 'dddddddd-2222-4222-8222-222222222222' RETURNING id
)
SELECT extensions.is((SELECT count(*) FROM changed), 1::bigint,
  'A tenant can update its own endpoint');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.headers', jsonb_build_object('x-komra-demo-session', repeat('a', 43))::text, true);
SET LOCAL ROLE anon;
SELECT extensions.is(
  public.current_application_user_id(), '11111111-1111-1111-1111-111111111111'::uuid,
  'An active demo session resolves only to the demo profile'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.endpoints WHERE hostname = 'tenant-isolation-host'),
  0::bigint, 'Demo users cannot read either customer organization'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.users WHERE id = 'aaaaaaaa-1111-4111-8111-111111111111'),
  0::bigint, 'Demo users cannot read the owner profile'
);
SELECT set_config('request.headers', jsonb_build_object('x-komra-demo-session', repeat('b', 43))::text, true);
SELECT extensions.is(
  public.current_application_user_id(), NULL::uuid,
  'A forged demo session token does not resolve a user'
);
RESET ROLE;
UPDATE public.application_sessions SET expires_at = now() - interval '1 minute'
WHERE token_hash = encode(extensions.digest(repeat('a', 43), 'sha256'), 'hex');
SELECT set_config('request.headers', jsonb_build_object('x-komra-demo-session', repeat('a', 43))::text, true);
SET LOCAL ROLE anon;
SELECT extensions.is(
  public.current_application_user_id(), NULL::uuid,
  'An expired demo session does not resolve a user'
);
RESET ROLE;
UPDATE public.application_sessions SET expires_at = now() + interval '15 minutes', revoked_at = now()
WHERE token_hash = encode(extensions.digest(repeat('a', 43), 'sha256'), 'hex');
SET LOCAL ROLE anon;
SELECT extensions.is(
  public.current_application_user_id(), NULL::uuid,
  'A revoked demo session does not resolve a user'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.users), 0::bigint,
  'A revoked demo session cannot read profiles'
);
SELECT set_config('request.headers', '{}', true);
SELECT extensions.is(
  (SELECT count(*) FROM public.endpoints), 0::bigint,
  'An anonymous request without a demo session cannot read endpoints'
);
RESET ROLE;

INSERT INTO public.packages (id, organization_id, name, version, package_type)
SELECT 'eeeeeeee-1111-4111-8111-111111111111', organization_id, 'isolation-package', '1', 'npm'
FROM public.legacy_data_organization;
SELECT extensions.throws_ok(
  $$INSERT INTO public.endpoint_packages (organization_id, endpoint_id, package_id)
    VALUES (
      'bbbbbbbb-2222-4222-8222-222222222222',
      'dddddddd-2222-4222-8222-222222222222',
      'eeeeeeee-1111-4111-8111-111111111111'
    )$$,
  '23503', NULL, 'An endpoint cannot link to another organization''s package'
);
SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.user_passwords', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.user_passwords', 'SELECT'),
  'Clients cannot read password hashes'
);

SELECT * FROM extensions.finish();
ROLLBACK;
