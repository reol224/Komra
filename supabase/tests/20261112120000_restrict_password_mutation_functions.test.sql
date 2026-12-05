CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(6);

SELECT extensions.ok(
  NOT has_function_privilege('anon', 'public.upgrade_password_security(uuid,text)', 'EXECUTE'),
  'Anonymous clients cannot change passwords'
);
SELECT extensions.ok(
  NOT has_function_privilege('authenticated', 'public.upgrade_password_security(uuid,text)', 'EXECUTE'),
  'Authenticated clients cannot change passwords'
);
SELECT extensions.ok(
  has_function_privilege('service_role', 'public.upgrade_password_security(uuid,text)', 'EXECUTE'),
  'Service role can manage passwords'
);
SELECT extensions.ok(
  to_regprocedure('public.update_user_password(uuid,text)') IS NULL OR
  NOT has_function_privilege('anon', to_regprocedure('public.update_user_password(uuid,text)'), 'EXECUTE'),
  'Anonymous clients cannot use the legacy password updater'
);
SELECT extensions.ok(
  to_regprocedure('public.update_user_password(uuid,text)') IS NULL OR
  NOT has_function_privilege('authenticated', to_regprocedure('public.update_user_password(uuid,text)'), 'EXECUTE'),
  'Authenticated clients cannot use the legacy password updater'
);
SELECT extensions.ok(
  to_regprocedure('public.update_user_password(uuid,text)') IS NULL OR
  has_function_privilege('service_role', to_regprocedure('public.update_user_password(uuid,text)'), 'EXECUTE'),
  'Service role retains access to the legacy password updater if present'
);

SELECT * FROM extensions.finish();
ROLLBACK;
