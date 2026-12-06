import { NextResponse } from 'next/server';

function unavailable() {
  return NextResponse.json(
    { error: 'Account setup is temporarily unavailable while customer isolation is being secured.' },
    { status: 503 },
  );
}

export async function GET() {
  return unavailable();
}

export async function POST() {
  return unavailable();
}
