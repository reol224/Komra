CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(9);

DELETE FROM public.legacy_data_owner;
INSERT INTO auth.users (id, email, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('aaaaaaaa-1111-4111-8111-111111111190', 'old-owner-link@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('aaaaaaaa-2222-4222-8222-222222222290', 'approved-owner-link@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('aaaaaaaa-3333-4333-8333-333333333390', 'linked-owner@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
  ('aaaaaaaa-4444-4444-8444-444444444490', 'different-auth@komra.test', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);
INSERT INTO public.users (id, email, role, organization_id)
SELECT 'bbbbbbbb-2222-4222-8222-222222222290'::uuid, 'approved-owner-link@komra.test', 'analyst', organization_id
FROM public.legacy_data_organization WHERE singleton
UNION ALL
SELECT 'bbbbbbbb-3333-4333-8333-333333333390'::uuid, 'linked-owner@komra.test', 'analyst', organization_id
FROM public.legacy_data_organization WHERE singleton;
INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
SELECT 'bbbbbbbb-2222-4222-8222-222222222290'::uuid, organization_id, NULL::uuid FROM public.legacy_data_organization
UNION ALL
SELECT 'bbbbbbbb-3333-4333-8333-333333333390'::uuid, organization_id, 'aaaaaaaa-4444-4444-8444-444444444490'::uuid FROM public.legacy_data_organization;
INSERT INTO public.legacy_data_owner (auth_user_id) VALUES ('aaaaaaaa-1111-4111-8111-111111111190');
SELECT public.provision_designated_legacy_owner('aaaaaaaa-1111-4111-8111-111111111190');

SELECT extensions.ok(
  NOT has_function_privilege('anon', 'public.approve_legacy_owner_profile(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.approve_legacy_owner_profile(uuid,uuid)', 'EXECUTE')
  AND NOT has_table_privilege('authenticated', 'public.legacy_owner_profile_approvals', 'SELECT'),
  'Only an operator can approve or view profile links');
SELECT extensions.throws_ok(
  $$UPDATE public.legacy_data_owner SET auth_user_id = 'aaaaaaaa-2222-4222-8222-222222222290'$$,
  '23505', NULL, 'Matching email alone cannot link an existing profile');
SELECT extensions.throws_ok(
  $$SELECT public.approve_legacy_owner_profile('aaaaaaaa-3333-4333-8333-333333333390', 'bbbbbbbb-3333-4333-8333-333333333390')$$,
  '23505', NULL, 'A profile already linked to another Auth user cannot be approved');
SELECT extensions.throws_ok(
  $$SELECT public.approve_legacy_owner_profile('aaaaaaaa-2222-4222-8222-222222222290', '11111111-1111-1111-1111-111111111111')$$,
  '23505', NULL, 'A demo organization profile cannot be approved');
SELECT extensions.lives_ok(
  $$SELECT public.approve_legacy_owner_profile('aaaaaaaa-2222-4222-8222-222222222290', 'bbbbbbbb-2222-4222-8222-222222222290')$$,
  'The operator can explicitly approve a matching unlinked legacy profile');
SELECT extensions.lives_ok(
  $$UPDATE public.legacy_data_owner SET auth_user_id = 'aaaaaaaa-2222-4222-8222-222222222290'$$,
  'A verified owner can be transferred to the approved profile');
SELECT extensions.is(
  (SELECT user_id FROM public.organization_memberships WHERE auth_user_id = 'aaaaaaaa-2222-4222-8222-222222222290'),
  'bbbbbbbb-2222-4222-8222-222222222290'::uuid, 'The legacy profile UUID is preserved');
SELECT extensions.is(
  (SELECT role FROM public.users WHERE id = 'bbbbbbbb-2222-4222-8222-222222222290'),
  'admin', 'The approved profile receives the owner role');
SELECT extensions.is(
  (SELECT count(*) FROM public.organization_memberships WHERE auth_user_id = 'aaaaaaaa-1111-4111-8111-111111111190'),
  0::bigint, 'The previous owner no longer has legacy organization access');

SELECT * FROM extensions.finish();
ROLLBACK;
