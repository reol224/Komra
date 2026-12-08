import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json(
    { error: 'Checkout is temporarily unavailable while customer isolation is being secured.' },
    { status: 503 },
  );
}
