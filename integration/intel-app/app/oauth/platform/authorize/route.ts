// Authorization endpoint named in the Platform ChatGPT plugin's mcp.json (authorizationUrl). ChatGPT may leave out the
// RFC 8707 resource parameter when the plugin declares its OAuth URLs, so a missing resource is set to the Platform
// ChatGPT resource before handing over to the shared /oauth/authorize, which validates and runs the request unchanged.
// Staged from tarous89/trialy (integration/intel-app/app).
import { NextRequest, NextResponse } from "next/server";
import { oauthIssuer } from "@/app/lib/oauth-config";
import { platformResource } from "@/app/lib/platform-resource";

export const runtime = "nodejs";

export function GET(request: NextRequest) {
  if (process.env.PLATFORM_ENABLED==='false') return new Response(null,{status:404});
  const target = new URL("/oauth/authorize", oauthIssuer());
  target.search = request.nextUrl.search;
  if (!target.searchParams.get("resource")?.trim()) target.searchParams.set("resource", platformResource(true));
  return NextResponse.redirect(target, 302);
}
