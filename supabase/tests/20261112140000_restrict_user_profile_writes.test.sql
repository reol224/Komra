CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(5);

SELECT extensions.ok(
  NOT has_any_column_privilege('anon', 'public.users', 'INSERT')
  AND NOT has_any_column_privilege('anon', 'public.users', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.users', 'DELETE'),
  'Anonymous clients cannot write user profiles'
);
SELECT extensions.ok(
  NOT has_any_column_privilege('authenticated', 'public.users', 'INSERT')
  AND NOT has_any_column_privilege('authenticated', 'public.users', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.users', 'DELETE'),
  'Authenticated clients cannot write user profiles directly'
);
SELECT extensions.ok(
  has_table_privilege('service_role', 'public.users', 'INSERT')
  AND has_table_privilege('service_role', 'public.users', 'UPDATE')
  AND has_table_privilege('service_role', 'public.users', 'DELETE'),
  'The service role retains profile management access'
);
SELECT extensions.ok(
  has_table_privilege('anon', 'public.users', 'SELECT')
  AND has_table_privilege('authenticated', 'public.users', 'SELECT'),
  'Existing client profile reads remain available'
);
SELECT extensions.ok(
  NOT has_table_privilege('anon', 'public.users', 'TRUNCATE')
  AND NOT has_table_privilege('authenticated', 'public.users', 'TRUNCATE'),
  'Clients cannot truncate user profiles'
);

SELECT * FROM extensions.finish();
ROLLBACK;
