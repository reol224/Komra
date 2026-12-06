CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

BEGIN;

SELECT extensions.plan(5);

INSERT INTO public.users (id, email, full_name, role, organization_id)
SELECT 'bbbbbbbb-1111-4111-8111-111111111111', 'password-test@komra.test',
  'Password Test', 'viewer', organization_id
FROM public.legacy_data_organization WHERE singleton;

DO $$
BEGIN
  PERFORM public.upgrade_password_security('bbbbbbbb-1111-4111-8111-111111111111', 'test-only-password');
END;
$$;

SET LOCAL ROLE service_role;

SELECT extensions.ok(
  public.verify_user_password(
    input_user_id => 'bbbbbbbb-1111-4111-8111-111111111111',
    input_password => 'test-only-password'
  ),
  'Named arguments used by demo login verify a valid password'
);
SELECT extensions.ok(
  NOT public.verify_user_password('bbbbbbbb-1111-4111-8111-111111111111', 'wrong-password'),
  'An invalid password is rejected'
);
SELECT extensions.ok(
  NOT public.verify_user_password('bbbbbbbb-2222-4222-8222-222222222222', 'wrong-password'),
  'An unknown account is rejected'
);

RESET ROLE;

SELECT extensions.ok(
  NOT has_function_privilege('anon', 'public.verify_user_password(uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.verify_user_password(uuid,text)', 'EXECUTE'),
  'Clients cannot query password verification directly'
);
SELECT extensions.ok(
  has_function_privilege('service_role', 'public.verify_user_password(uuid,text)', 'EXECUTE'),
  'Demo login service can verify passwords'
);

SELECT * FROM extensions.finish();
ROLLBACK;
