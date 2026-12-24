// app/(auth)/portal/login/page.tsx — Portal sign in (screen record): a
// wholesale buyer enters through the same Auth boundary; the login action
// lands a customer-only account on the portal. Forgot password is a text link.
import { LoginForm } from "@/components/login-form";
import { redirect } from "next/navigation";
import { getRequestAuthContext } from "@/lib/auth/request-context";
import { signInDestination } from "@/lib/auth/invite";

export const metadata = { title: "Portal sign in" };

// "expired" is where lib/commands/client.ts sends a buyer whose session lapsed; `next` is the page they were on.
const ERRORS: Record<string, string> = { "1": "Incorrect email or password.", expired: "Your session expired. Sign in again." };

export default async function PortalLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const auth = getRequestAuthContext();
  const { error, next } = await searchParams;
  if (await auth.getIdentity()) redirect(await signInDestination(auth, next));
  return <LoginForm portal error={error ? ERRORS[error] ?? "Sign-in failed." : undefined} next={next} />;
}
