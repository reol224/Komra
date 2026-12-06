CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(6);

INSERT INTO auth.users (id, email, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('dddddddd-1111-4111-8111-111111111111', 'owner-one@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('dddddddd-2222-4222-8222-222222222222', 'owner-two@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('dddddddd-3333-4333-8333-333333333333', 'owner-unverified@komra.test', NULL, now(), now(), '{}'::jsonb, '{}'::jsonb);

SELECT extensions.throws_ok(
  $$INSERT INTO public.legacy_data_owner (auth_user_id)
    VALUES ('dddddddd-3333-4333-8333-333333333333')$$,
  '23514', NULL, 'An unverified account cannot be designated'
);

INSERT INTO public.legacy_data_owner (auth_user_id)
VALUES ('dddddddd-1111-4111-8111-111111111111');

SELECT extensions.throws_ok(
  $$INSERT INTO public.legacy_data_owner (auth_user_id)
    VALUES ('dddddddd-2222-4222-8222-222222222222')$$,
  '23505', NULL, 'Only one legacy data owner can be designated'
);
SELECT extensions.throws_ok(
  $$INSERT INTO public.legacy_data_owner (singleton, auth_user_id)
    VALUES (false, 'dddddddd-2222-4222-8222-222222222222')$$,
  '23514', NULL, 'The singleton cannot be bypassed'
);
SELECT extensions.throws_ok(
  $$DELETE FROM auth.users WHERE id = 'dddddddd-1111-4111-8111-111111111111'$$,
  '23503', NULL, 'Deleting the owner cannot silently clear the designation'
);
SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.legacy_data_owner', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.legacy_data_owner', 'INSERT')
  AND has_table_privilege('service_role', 'public.legacy_data_owner', 'SELECT'),
  'The designation is accessible only to the service role'
);
SELECT extensions.ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.legacy_data_owner'::regclass),
  'The designation has row security enabled'
);

SELECT * FROM extensions.finish();
ROLLBACK;
