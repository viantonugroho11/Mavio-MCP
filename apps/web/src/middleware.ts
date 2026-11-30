import { NextResponse, type NextRequest } from "next/server";
import { isSingleUser } from "@/lib/auth-mode";

const PUBLIC_PATHS = ["/login", "/auth"];
const COOKIE_NAME = "mavio_sid";

export function middleware(req: NextRequest): NextResponse {
  const { pathname, search } = req.nextUrl;

  // Single-user mode has no sign-in: the login page just leads home.
  if (isSingleUser()) {
    if (pathname === "/login") {
      const url = req.nextUrl.clone();
      url.pathname = "/";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (isPublic) return NextResponse.next();

  const hasSession = req.cookies.get(COOKIE_NAME)?.value;
  if (hasSession) return NextResponse.next();

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?return_to=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/|favicon|.*\\.).*)"],
  // Node runtime so MAVIO_AUTH_MODE is read when the container starts, not
  // frozen at build time as it would be in the edge runtime (ADR-032).
  runtime: "nodejs",
};
