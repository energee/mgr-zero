// lib/auth/action-failure.ts — tells a form that failed on the server apart from a page that failed to load.
// Both reach the same error.tsx, and React strips everything but the digest on the way to the browser.
import { unstable_rethrow } from "next/navigation";

/** Starts the digest of a failed form; claimAutoRetry (components/mgr/route-error.tsx) looks for it. */
export const ACTION_DIGEST = "action-";

/** Wraps a form's server action. When it fails, the error card stays: reloading the page
 *  would hide the failure behind an empty form. `cause` keeps the real error for the server log. */
export function formAction<Args extends unknown[], Result>(run: (...args: Args) => Promise<Result>) {
  return async (...args: Args): Promise<Result> => {
    try {
      return await run(...args);
    } catch (cause) {
      unstable_rethrow(cause); // redirect() and notFound() throw too, and are not failures
      throw Object.assign(new Error("form action failed", { cause }), { digest: `${ACTION_DIGEST}${crypto.randomUUID()}` });
    }
  };
}
