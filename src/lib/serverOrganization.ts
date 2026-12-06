import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { DEMO_DATA_ACCESS_AVAILABLE } from "@/lib/demoAccounts";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export const supabaseAdmin = createClient(
  supabaseUrl,
  process.env.SUPABASE_SERVICE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

export interface OrganizationPrincipal {
  userId: string;
  organizationId: string;
  role: "admin" | "analyst" | "viewer";
  isDemo: boolean;
}

export async function resolveOrganizationPrincipal(
  request: NextRequest,
): Promise<OrganizationPrincipal | null> {
  const authorization = request.headers.get("authorization");
  const accessToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (authorization && !accessToken) return null;

  let userId: string | null = null;
  let authUserId: string | null = null;
  let demoSession = false;
  if (accessToken) {
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(accessToken);
    if (error || !user?.email || !user.email_confirmed_at) return null;
    authUserId = user.id;
  } else {
    if (!DEMO_DATA_ACCESS_AVAILABLE) return null;
    const token = request.cookies.get("komra_demo_session")?.value;
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const { data: session, error } = await supabaseAdmin
      .from("application_sessions")
      .select("user_id")
      .eq("token_hash", createHash("sha256").update(token).digest("hex"))
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (error) throw error;
    if (!session) return null;
    userId = session.user_id;
    demoSession = true;
  }

  let membershipQuery = supabaseAdmin
    .from("organization_memberships")
    .select("user_id, organization_id");
  if (authUserId) {
    membershipQuery = membershipQuery.eq("auth_user_id", authUserId);
  } else if (userId) {
    membershipQuery = membershipQuery.eq("user_id", userId);
  } else {
    return null;
  }
  const { data: membership, error: membershipError } = await membershipQuery.maybeSingle();
  if (membershipError) throw membershipError;
  if (!membership) return null;

  const [{ data: organization, error: organizationError }, { data: profile, error: profileError }] =
    await Promise.all([
      supabaseAdmin.from("organizations").select("is_demo").eq("id", membership.organization_id).maybeSingle(),
      supabaseAdmin.from("users").select("role, organization_id").eq("id", membership.user_id).maybeSingle(),
    ]);
  if (organizationError) throw organizationError;
  if (profileError) throw profileError;
  if (
    !organization ||
    !profile ||
    profile.organization_id !== membership.organization_id ||
    (demoSession && !organization.is_demo) ||
    !["admin", "analyst", "viewer"].includes(profile.role)
  ) return null;

  if (accessToken) {
    const { data: authorizedUserId, error: authorizationError } =
      await createOrganizationClient(request).rpc("current_application_user_id");
    if (authorizationError) throw authorizationError;
    if (authorizedUserId !== membership.user_id) return null;
  }

  return {
    userId: membership.user_id,
    organizationId: membership.organization_id,
    role: profile.role,
    isDemo: organization.is_demo,
  };
}

export function createOrganizationClient(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  const token = request.cookies.get("komra_demo_session")?.value;
  const headers: Record<string, string> = authorization
    ? { Authorization: authorization }
    : { "x-komra-demo-session": token ?? "" };
  return createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers },
  });
}
