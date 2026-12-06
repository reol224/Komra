DROP FUNCTION IF EXISTS public.verify_user_password(uuid, text);

CREATE FUNCTION public.verify_user_password(input_user_id uuid, input_password text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  stored_hash text;
BEGIN
  SELECT password_hash INTO stored_hash
  FROM public.user_passwords
  WHERE user_id = input_user_id;

  IF stored_hash IS NULL THEN
    PERFORM extensions.crypt(input_password, extensions.gen_salt('bf', 12));
    RETURN false;
  END IF;

  RETURN extensions.crypt(input_password, stored_hash) = stored_hash;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_user_password(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_user_password(uuid, text)
  TO service_role;
