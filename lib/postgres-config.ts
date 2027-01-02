import type pg from "pg";

export function postgresConnectionConfig(url: URL, ca?: string): pg.ClientConfig {
  if (ca) {
    // pg lets URL SSL options override the explicit CA configuration.
    for (const key of ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"]) url.searchParams.delete(key);
  }
  return {
    connectionString: url.toString(),
    ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}),
  };
}
