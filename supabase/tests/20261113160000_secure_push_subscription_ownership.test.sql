CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT extensions.plan(8);

INSERT INTO public.organizations (id, name) VALUES
  ('aaaaaaaa-1111-4111-8111-111111111160', 'Push test A'),
  ('aaaaaaaa-2222-4222-8222-222222222260', 'Push test B');
INSERT INTO public.users (id, email, role, organization_id) VALUES
  ('bbbbbbbb-1111-4111-8111-111111111160', 'push-a@komra.test', 'admin', 'aaaaaaaa-1111-4111-8111-111111111160'),
  ('bbbbbbbb-2222-4222-8222-222222222260', 'push-b@komra.test', 'admin', 'aaaaaaaa-2222-4222-8222-222222222260');
INSERT INTO public.organization_memberships (user_id, organization_id) VALUES
  ('bbbbbbbb-1111-4111-8111-111111111160', 'aaaaaaaa-1111-4111-8111-111111111160'),
  ('bbbbbbbb-2222-4222-8222-222222222260', 'aaaaaaaa-2222-4222-8222-222222222260');

SELECT extensions.ok(
  NOT has_function_privilege('anon', 'public.activate_organization_push_subscription(uuid,uuid,text,text,text,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.activate_organization_push_subscription(uuid,uuid,text,text,text,text)', 'EXECUTE'),
  'Clients cannot claim subscription ownership directly'
);
SELECT extensions.throws_ok(
  $$SELECT public.activate_organization_push_subscription(
    'aaaaaaaa-1111-4111-8111-111111111160', 'bbbbbbbb-2222-4222-8222-222222222260',
    'https://push.example.test/device', 'key', 'auth', 'test')$$,
  '42501', NULL, 'User must belong to the claimed organization'
);
SELECT extensions.lives_ok(
  $$SELECT public.activate_organization_push_subscription(
    'aaaaaaaa-1111-4111-8111-111111111160', 'bbbbbbbb-1111-4111-8111-111111111160',
    'https://push.example.test/device', 'key-a', 'auth-a', 'test')$$,
  'The first user can activate a browser subscription'
);
SELECT extensions.lives_ok(
  $$SELECT public.activate_organization_push_subscription(
    'aaaaaaaa-1111-4111-8111-111111111160', 'bbbbbbbb-1111-4111-8111-111111111160',
    'https://push.example.test/device', 'key-a', 'auth-a', 'test')$$,
  'Reactivating the same subscription is idempotent'
);
SELECT extensions.lives_ok(
  $$SELECT public.activate_organization_push_subscription(
    'aaaaaaaa-2222-4222-8222-222222222260', 'bbbbbbbb-2222-4222-8222-222222222260',
    'https://push.example.test/device', 'key-b', 'auth-b', 'test')$$,
  'A new user can claim the same browser subscription'
);
SELECT extensions.is(
  (SELECT count(*) FROM public.push_subscriptions WHERE endpoint = 'https://push.example.test/device' AND is_active),
  1::bigint, 'Only one subscription is active per endpoint'
);
SELECT extensions.is(
  (SELECT application_user_id FROM public.push_subscriptions WHERE endpoint = 'https://push.example.test/device' AND is_active),
  'bbbbbbbb-2222-4222-8222-222222222260'::uuid, 'The latest user owns the active subscription'
);
SELECT extensions.throws_ok(
  $$UPDATE public.push_subscriptions SET is_active = true
    WHERE endpoint = 'https://push.example.test/device'
      AND application_user_id = 'bbbbbbbb-1111-4111-8111-111111111160'$$,
  '23505', NULL, 'The database rejects a second active owner'
);
SELECT * FROM extensions.finish();
ROLLBACK;
