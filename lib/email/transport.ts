// Server transport only. The durable job owns the immutable body and retry window.
import "server-only";
import { z } from "zod";

// `to` is only required, not re-validated: see the lease parse in ./jobs.
export const orderEmailSchema = z.object({ from: z.string().min(1), to: z.string().min(1), subject: z.string(), text: z.string() });
export type OrderEmail = z.infer<typeof orderEmailSchema>;

export type EmailFailureCategory = "authentication" | "rate_limit" | "outage" | "concurrent_request" | "rejected" | "network" | "malformed_response";

// Diagnostic metadata is fixed by this transport, never copied from a provider payload.
export class EmailProviderError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly category: EmailFailureCategory, readonly providerStatus?: number) { super(message); }
}

export async function sendOrderEmail(deliveryId: string, message: OrderEmail, apiKey: string): Promise<string> {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `order-confirmation/${deliveryId}` },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(15_000),
  });
  // Only a conflict needs its body to distinguish a concurrent send from a
  // rejected key. Losing that distinction is not a definitive rejection.
  const { status } = response;
  const result: unknown = await response.json().catch((error: unknown) => {
    if (!response.ok && status !== 409) return null; // Status alone decides these errors.
    const category = error instanceof SyntaxError ? "malformed_response" : "network";
    throw new EmailProviderError("Email provider response could not be read", true, category, status);
  });
  if (!response.ok) {
    const name = (result as { name?: unknown } | null)?.name;
    // 401/403 are our key or sending domain, not this buyer: retry until the
    // configuration is fixed rather than permanently blocking the confirmation.
    let category: EmailFailureCategory = "rejected";
    if (status === 401 || status === 403) category = "authentication";
    else if (status === 408) category = "network";
    else if (status === 429) category = "rate_limit";
    else if (status >= 500) category = "outage";
    else if (status === 409 && name === "concurrent_idempotent_requests") category = "concurrent_request";
    else if (status === 409 && (typeof name !== "string" || !name)) category = "malformed_response";
    throw new EmailProviderError(`Email provider rejected request (${status})`, category !== "rejected", category, status);
  }
  if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string" || !result.id) {
    throw new EmailProviderError("Email provider response has no id", true, "malformed_response", response.status);
  }
  return result.id;
}
