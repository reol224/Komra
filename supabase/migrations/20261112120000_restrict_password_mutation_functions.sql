REVOKE ALL ON FUNCTION public.upgrade_password_security(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upgrade_password_security(uuid, text)
  TO service_role;

DO $$
BEGIN
  IF to_regprocedure('public.update_user_password(uuid,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.update_user_password(uuid, text)
      FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.update_user_password(uuid, text)
      TO service_role;
  END IF;
END;
$$;
