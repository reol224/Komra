import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { DEMO_ACCOUNT_EMAILS } from '@/lib/demoAccounts';
import { recordFailedSignIn } from '@/lib/failedSignInAudit';

const SESSION_COOKIE = 'komra_demo_session';
const sessionDurations: Record<string, number> = {
  admin: 15 * 60,
  analyst: 30 * 60,
  viewer: 30 * 60,
};

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

/** Hashes an opaque demo-session token before it is stored or queried. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Expires the demo-session cookie on a response. */
function clearSessionCookie(response: NextResponse): NextResponse {
  response.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  return response;
}

/** Restores a demo identity only while its server-side session remains valid. */
export async function GET(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const headers = { 'Cache-Control': 'no-store' };
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return NextResponse.json({ error: 'Session expired.' }, { status: 401, headers });
  }

  const { data: session, error: sessionError } = await supabase
    .from('application_sessions')
    .select('user_id')
    .eq('token_hash', hashToken(token))
    .is('revoked_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle();
  if (sessionError) {
    console.error('Unable to verify demo session:', sessionError);
    return NextResponse.json({ error: 'Unable to verify session.' }, { status: 500, headers });
  }
  if (!session) {
    return clearSessionCookie(NextResponse.json({ error: 'Session expired.' }, { status: 401, headers }));
  }

  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id, email, full_name, role, mfa_enabled, last_activity')
    .eq('id', session.user_id)
    .maybeSingle();
  if (userError) {
    console.error('Unable to load demo session user:', userError);
    return NextResponse.json({ error: 'Unable to verify session.' }, { status: 500, headers });
  }
  if (!user || !DEMO_ACCOUNT_EMAILS.has(user.email) || !sessionDurations[user.role]) {
    return clearSessionCookie(NextResponse.json({ error: 'Session expired.' }, { status: 401, headers }));
  }
  return NextResponse.json({ user }, { headers });
}

/** Verifies demo credentials, creates a session, and best-effort records login time. */
export async function POST(request: NextRequest) {
  let credentials: unknown;
  try {
    credentials = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid sign-in request.' }, { status: 400 });
  }

  if (
    credentials === null
    || typeof credentials !== 'object'
    || !('email' in credentials)
    || typeof credentials.email !== 'string'
    || credentials.email.trim().length < 1
    || credentials.email.length > 320
    || !('password' in credentials)
    || typeof credentials.password !== 'string'
    || credentials.password.length > 1024
  ) {
    return NextResponse.json({ error: 'Invalid sign-in request.' }, { status: 400 });
  }
  const { email, password } = credentials;
  const rejectCredentials = async () => {
    try {
      await recordFailedSignIn(supabase, email);
    } catch (error) {
      console.error('Unable to record failed demo sign-in:', error);
      return NextResponse.json({ error: 'Unable to sign in right now.' }, { status: 503 });
    }
    return NextResponse.json({ error: 'Invalid login credentials.' }, { status: 401 });
  };
  if (!DEMO_ACCOUNT_EMAILS.has(email)) {
    return rejectCredentials();
  }

  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id, email, full_name, role, mfa_enabled, last_activity')
    .eq('email', email)
    .maybeSingle();

  if (userError) {
    console.error('Unable to load demo sign-in account:', userError);
    return NextResponse.json({ error: 'Unable to sign in right now.' }, { status: 500 });
  }
  if (!user || !sessionDurations[user.role]) {
    return rejectCredentials();
  }

  const { data: isValid, error: verificationError } = await supabase.rpc(
    'verify_user_password',
    { input_user_id: user.id, input_password: password },
  );
  if (verificationError) {
    console.error('Unable to verify demo sign-in credentials:', verificationError);
    return NextResponse.json({ error: 'Unable to sign in right now.' }, { status: 500 });
  }
  if (isValid !== true) {
    return rejectCredentials();
  }

  const duration = sessionDurations[user.role];
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + duration * 1000).toISOString();
  const previousToken = request.cookies.get(SESSION_COOKIE)?.value;

  if (previousToken) {
    const { error: revokeError } = await supabase
      .from('application_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('token_hash', hashToken(previousToken))
      .is('revoked_at', null);
    if (revokeError) {
      console.error('Unable to revoke previous demo session:', revokeError);
      return NextResponse.json({ error: 'Unable to sign in right now.' }, { status: 500 });
    }
  }

  const { error: sessionError } = await supabase
    .from('application_sessions')
    .insert({
      token_hash: tokenHash,
      user_id: user.id,
      expires_at: expiresAt,
    });
  if (sessionError) {
    console.error('Unable to create demo application session:', sessionError);
    return NextResponse.json({ error: 'Unable to sign in right now.' }, { status: 500 });
  }

  const loginTime = new Date().toISOString();
  const { error: loginUpdateError } = await supabase
    .from('users')
    .update({ last_login: loginTime, last_activity: loginTime })
    .eq('id', user.id);
  if (loginUpdateError) {
    console.error('Unable to record demo user login:', loginUpdateError);
  }

  const response = NextResponse.json({
    user: {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      mfa_enabled: user.mfa_enabled,
      last_activity: user.last_activity,
    },
  });
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: duration,
  });
  return response;
}

/** Revokes the presented demo session before clearing its cookie. */
export async function DELETE(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    const { error } = await supabase
      .from('application_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('token_hash', hashToken(token))
      .is('revoked_at', null);

    if (error) {
      console.error('Unable to revoke demo application session:', error);
      return NextResponse.json({ error: 'Unable to end the application session.' }, { status: 500 });
    }
  }

  return clearSessionCookie(new NextResponse(null, { status: 204 }));
}
