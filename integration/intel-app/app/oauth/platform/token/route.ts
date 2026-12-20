// Token endpoint named in the Platform ChatGPT plugin's mcp.json (tokenUrl). Like /oauth/platform/authorize, it sets a
// missing resource to the Platform ChatGPT resource, then exchanges the code or refresh token exactly as /oauth/token
// does; codes and tokens stay bound to the resource they were issued for.
// Staged from tarous89/trialy (integration/intel-app/app).
import { NextRequest } from "next/server";
import { exchangeAuthorizationCode, exchangeRefreshToken, oauthError } from "@/app/lib/oauth-server";
import { platformResource } from "@/app/lib/platform-resource";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (process.env.PLATFORM_ENABLED==='false') return new Response(null,{status:404});
  const form = await request.formData().catch(() => null);
  if (!form) return oauthError("invalid_request", "Form-encoded OAuth parameters are required.");
  const resource = form.get("resource");
  if (typeof resource !== "string" || !resource.trim()) form.set("resource", platformResource(true));
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") return exchangeAuthorizationCode(form);
  if (grantType === "refresh_token") return exchangeRefreshToken(form);
  return oauthError("unsupported_grant_type", "Only authorization_code and refresh_token are supported.");
}
