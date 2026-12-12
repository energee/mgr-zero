import { describe, expect, it } from "vitest";
import { assertLocalSeedUrl } from "@/scripts/seed-dev-url";

describe("development seed URL guard", () => {
  it.each(["http://localhost:54341", "https://localhost:54341/", "http://127.0.0.1:54341"])("allows %s", (url) => expect(() => assertLocalSeedUrl(url)).not.toThrow());
  it.each(["https://project.supabase.co", "http://localhost.evil.test", "http://user:pass@localhost:54341", "http://@localhost:54341", "http://:@localhost:54341", "ftp://localhost/x", "not a url", "http://localhost:54351", "http://127.0.0.1:54342", "https://localhost", "http://localhost:54341/rest/v1", "http://localhost:54341/?target=hosted", "http://localhost:54341/#hosted"])("refuses %s", (url) => expect(() => assertLocalSeedUrl(url)).toThrow(/local Supabase/));
});
