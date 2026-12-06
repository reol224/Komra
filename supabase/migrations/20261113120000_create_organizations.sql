CREATE TABLE public.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX organizations_single_demo
  ON public.organizations (is_demo)
  WHERE is_demo;

CREATE TABLE public.organization_memberships (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX organization_memberships_organization_id
  ON public.organization_memberships (organization_id);

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_memberships ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.organizations, public.organization_memberships
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.organizations, public.organization_memberships
  TO service_role;
