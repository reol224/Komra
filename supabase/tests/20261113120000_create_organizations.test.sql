CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(6);

INSERT INTO public.organizations (id, name, is_demo)
VALUES
  ('aaaaaaaa-1111-4111-8111-111111111111', 'Test organization', false);

INSERT INTO public.users (id, email, full_name, role, organization_id)
VALUES
  ('bbbbbbbb-1111-4111-8111-111111111111', 'membership-test@komra.test', 'Test', 'viewer',
    'aaaaaaaa-1111-4111-8111-111111111111'),
  ('bbbbbbbb-2222-4222-8222-222222222222', 'second-membership-test@komra.test', 'Test Two', 'viewer',
    (SELECT id FROM public.organizations WHERE is_demo));

INSERT INTO auth.users (id, email, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
VALUES ('cccccccc-1111-4111-8111-111111111111', 'membership-test@komra.test', now(), now(), '{}'::jsonb, '{}'::jsonb);

INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
VALUES ('bbbbbbbb-1111-4111-8111-111111111111', 'aaaaaaaa-1111-4111-8111-111111111111', 'cccccccc-1111-4111-8111-111111111111');

SELECT extensions.ok(
  EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.organization_memberships'::regclass
      AND contype IN ('p', 'u')
      AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
        WHERE attrelid = 'public.organization_memberships'::regclass AND attname = 'user_id')]::smallint[]
  ), 'An application user can belong to only one organization'
);
SELECT extensions.throws_ok(
  $$INSERT INTO public.organization_memberships (user_id, organization_id, auth_user_id)
    VALUES ('bbbbbbbb-2222-4222-8222-222222222222', (SELECT id FROM public.organizations WHERE is_demo), 'cccccccc-1111-4111-8111-111111111111')$$,
  '23505', NULL,
  'An authentication identity can belong to only one organization'
);
SELECT extensions.throws_ok(
  $$INSERT INTO public.organizations (name, is_demo) VALUES ('Second demo', true)$$,
  '23505', NULL,
  'Only one demo organization can exist'
);
SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.organizations', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.organizations', 'SELECT'),
  'Clients cannot access organization records before isolation is implemented'
);
SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.organization_memberships', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.organization_memberships', 'INSERT'),
  'Clients cannot assign their own memberships'
);
SELECT extensions.ok(
  has_table_privilege('service_role', 'public.organizations', 'SELECT')
  AND has_table_privilege('service_role', 'public.organization_memberships', 'INSERT'),
  'Server-side organization management retains access'
);

SELECT * FROM extensions.finish();
ROLLBACK;
