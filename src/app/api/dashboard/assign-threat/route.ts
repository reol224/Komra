import { NextRequest, NextResponse } from 'next/server';
import { createOrganizationClient, resolveOrganizationPrincipal } from '@/lib/serverOrganization';

const validPriorities = ['critical', 'high', 'medium', 'low'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function responseForDatabaseError(error: { code?: string; message: string }) {
  if (error.code === '42501') {
    return NextResponse.json({ error: 'You are not authorized to assign this finding.' }, { status: 403 });
  }
  if (error.code === '40001') {
    return NextResponse.json(
      { error: 'The finding changed before it could be assigned. Refresh and retry.' },
      { status: 409 },
    );
  }
  console.error('Unable to assign finding:', error);
  return NextResponse.json({ error: 'Unable to assign this finding.' }, { status: 500 });
}

export async function POST(request: NextRequest) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid assignment request.' }, { status: 400 });
  }

  if (!input || typeof input !== 'object') {
    return NextResponse.json({ error: 'Invalid assignment request.' }, { status: 400 });
  }
  const { vulnerabilityId, cveId, endpointId, assignedTo, priority, notes } =
    input as Record<string, unknown>;
  if (
    typeof vulnerabilityId !== 'string'
    || !UUID_PATTERN.test(vulnerabilityId)
    || typeof cveId !== 'string'
    || cveId.length === 0
    || typeof endpointId !== 'string'
    || !UUID_PATTERN.test(endpointId)
    || typeof assignedTo !== 'string'
    || !UUID_PATTERN.test(assignedTo)
    || typeof priority !== 'string'
    || !validPriorities.includes(priority)
    || typeof notes !== 'string'
  ) {
    return NextResponse.json({ error: 'Invalid assignment request.' }, { status: 400 });
  }

  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal) {
      return NextResponse.json({ error: 'Sign in to assign findings.' }, { status: 401 });
    }
    const result = await createOrganizationClient(request).rpc('assign_agent_threat', {
      p_vulnerability_id: vulnerabilityId,
      p_cve_identifier: cveId,
      p_endpoint_id: endpointId,
      p_assignee_id: assignedTo,
      p_priority: priority,
      p_notes: notes,
    });
    if (result.error) return responseForDatabaseError(result.error);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Unable to authorize finding assignment:', error);
    return NextResponse.json({ error: 'Unable to assign this finding.' }, { status: 500 });
  }
}
