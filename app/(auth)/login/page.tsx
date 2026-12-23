/**
 * Staff sign-in page. Renders the shadcn-based LoginForm. Arrives with
 * `?error=email` for an invalid passwordless email, or `?error=expired` from
 * lib/commands/client.ts when a command answered 401 (the session ended mid-work).
 */
import { LoginForm } from "@/components/login-form"
import { redirect } from "next/navigation"
import { getRequestAuthContext } from "@/lib/auth/request-context"
import { signInDestination } from "@/lib/auth/invite"

export const metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  "1": "Incorrect email or password.",
  email: "Enter a valid email address.",
  // Readings queued offline outlive the session (lib/composer/outbox.ts).
  expired: "Your session expired. Sign in again. Queued readings are still on this device: sign in as the original user and brewery to retry them.",
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; sent?: string; next?: string }>
}) {
  const auth = getRequestAuthContext()
  const { error, sent, next } = await searchParams
  if (await auth.getIdentity()) redirect(await signInDestination(auth, next))
  return <LoginForm error={error ? ERRORS[error] ?? "Sign-in failed." : undefined} sent={Boolean(sent)} next={next} />
}
