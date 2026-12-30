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
  // app/(auth)/auth/confirm sends an emailed sign-in link that no longer works here.
  link: "This sign-in link was used, has timed out, or was opened in a different browser. Enter your email and select Email me a link, then open the new link in this browser.",
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; sent?: string; next?: string }>
}) {
  const auth = getRequestAuthContext()
  const { error, sent, next } = await searchParams
  if (await auth.getIdentity()) redirect(await signInDestination(auth, next))
  // The key gives each outcome a fresh form: LoginForm would otherwise keep showing its first error.
  return <LoginForm key={`${error}:${sent}`} error={error ? ERRORS[error] ?? "Sign-in failed." : undefined} sent={Boolean(sent)} next={next} />
}
