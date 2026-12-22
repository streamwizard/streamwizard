// Paths that render without an admin session. src/proxy.ts denies everything
// else before any page runs. API routes check their own bearer secret or admin
// session.
const PUBLIC_PATHS = ["/login", "/auth", "/no-access", "/api", "/monitoring"];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
