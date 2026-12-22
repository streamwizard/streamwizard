import { renderSecurityTxt } from "@/lib/seo/security-txt";

// Generated file (RFC 9116), like llms.txt: rendered once at build time.
export const dynamic = "force-static";

export function GET(): Response {
  return new Response(renderSecurityTxt(), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
