import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAccessTokenValid } from '@/lib/auth-redirect';

/**
 * A signed-in user must never see the login or register page.
 *
 * The session cookie holds the access token, so a live token redirects to
 * the dashboard on the server, before any form can flash. An expired cookie
 * is left alone here: a valid refresh token may still exist in local
 * storage, and the client auth gate makes that final call.
 */
export function proxy(request: NextRequest) {
  const token = request.cookies.get('token')?.value;
  if (isAccessTokenValid(token)) {
    return NextResponse.redirect(new URL('/overview', request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/login', '/register'],
};
