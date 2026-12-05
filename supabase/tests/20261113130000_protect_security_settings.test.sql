CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(8);

SELECT extensions.ok(
  NOT has_any_column_privilege('anon', 'public.permissions', 'INSERT')
  AND NOT has_any_column_privilege('anon', 'public.permissions', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.permissions', 'DELETE'),
  'Anonymous clients cannot alter permission definitions'
);
SELECT extensions.ok(
  NOT has_any_column_privilege('anon', 'public.role_permissions', 'INSERT')
  AND NOT has_any_column_privilege('anon', 'public.role_permissions', 'UPDATE')
  AND NOT has_table_privilege('anon', 'public.role_permissions', 'DELETE'),
  'Anonymous clients cannot alter role permissions'
);
SELECT extensions.ok(
  NOT has_any_column_privilege('authenticated', 'public.permissions', 'INSERT')
  AND NOT has_any_column_privilege('authenticated', 'public.permissions', 'UPDATE')
  AND NOT has_any_column_privilege('authenticated', 'public.role_permissions', 'UPDATE')
  AND NOT has_any_column_privilege('authenticated', 'public.role_permissions', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.permissions', 'DELETE')
  AND NOT has_table_privilege('authenticated', 'public.role_permissions', 'DELETE'),
  'Authenticated clients cannot alter global permissions directly'
);
SELECT extensions.ok(
  has_table_privilege('anon', 'public.permissions', 'SELECT')
  AND has_table_privilege('authenticated', 'public.role_permissions', 'SELECT'),
  'Clients can still read the permission matrix'
);
SELECT extensions.ok(
  NOT has_any_column_privilege('anon', 'public.mfa_secrets', 'SELECT')
  AND NOT has_any_column_privilege('authenticated', 'public.mfa_secrets', 'SELECT')
  AND NOT has_any_column_privilege('anon', 'public.admin_setup', 'SELECT')
  AND NOT has_any_column_privilege('authenticated', 'public.admin_setup', 'SELECT'),
  'Clients cannot read MFA secrets or setup credentials'
);
SELECT extensions.ok(
  NOT has_any_column_privilege('anon', 'public.mfa_secrets', 'UPDATE')
  AND NOT has_any_column_privilege('authenticated', 'public.admin_setup', 'INSERT')
  AND NOT has_table_privilege('anon', 'public.admin_setup', 'DELETE'),
  'Clients cannot modify MFA or setup records directly'
);
SELECT extensions.ok(
  (SELECT bool_and(relrowsecurity) FROM pg_class
   WHERE oid IN ('public.admin_setup'::regclass, 'public.mfa_secrets'::regclass)),
  'Sensitive setup tables enforce row security'
);
SELECT extensions.ok(
  has_table_privilege('service_role', 'public.role_permissions', 'UPDATE')
  AND has_table_privilege('service_role', 'public.mfa_secrets', 'SELECT')
  AND has_table_privilege('service_role', 'public.admin_setup', 'SELECT'),
  'The service role retains access for secure workflows'
);

SELECT * FROM extensions.finish();
ROLLBACK;
