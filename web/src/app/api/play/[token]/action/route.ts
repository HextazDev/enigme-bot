import { NextRequest, NextResponse } from 'next/server';
import { postPlayAction } from '@/lib/bot-api';
import { handleBotApiError, readJsonBody } from '@/lib/route-helpers';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  try {
    const result = await postPlayAction(token, parsed.data);
    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return handleBotApiError(error, { noStore: true });
  }
}
