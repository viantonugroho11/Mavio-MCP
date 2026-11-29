/**
 * Plain copy for `/login?error=<code>` (ADR-031). Codes come from the server's
 * OIDC callback; anything unknown gets the generic message, never the raw code.
 */
const MESSAGES: Record<string, string> = {
  domain_not_allowed:
    "This account isn’t part of an allowed organization. Sign in with your work account.",
  email_unverified: "Your sign-in provider hasn’t verified this email address. Verify it there, then try again.",
  missing_subject: "Your sign-in provider didn’t say who you are. Try again, or ask your admin to check the provider.",
  access_denied: "Sign-in was cancelled. Choose a sign-in method to try again.",
  state_invalid: "This sign-in link expired or was already used. Start again from this page.",
  role_sync_failed: "Mavio couldn’t update your access. Try again in a moment; if it keeps happening, tell your admin.",
  provider_unavailable: "This sign-in method isn’t available right now. Try another one, or ask your admin.",
  token_exchange_failed: "Mavio couldn’t finish signing you in with your provider. Try again.",
  idp_error: "Your sign-in provider returned an error. Try again, or ask your admin to check the provider.",
};

const GENERIC = "Sign-in didn’t complete. Try again.";

export function loginErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return MESSAGES[code] ?? GENERIC;
}
