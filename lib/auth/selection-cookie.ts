// lib/auth/selection-cookie.ts — cookie options shared by every place that remembers an account choice.
/** For the `brewery` and `customer` cookies. The choice lasts 400 days, as the Supabase
 *  sign-in cookie does, so closing the browser cannot sign someone back in to another account. */
export const SELECTION_COOKIE = { path: "/", sameSite: "lax", maxAge: 400 * 24 * 60 * 60 } as const;
