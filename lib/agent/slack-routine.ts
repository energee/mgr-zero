export type SlackRoutineConfig = { url: string; token: string };

/** undefined keeps the API worker; null disables an incomplete routine deployment. */
export function slackRoutineConfig(): SlackRoutineConfig | null | undefined {
  const { CLAUDE_ROUTINE_URL: url, CLAUDE_ROUTINE_TOKEN: token } = process.env;
  if (url === undefined && token === undefined) return undefined;
  if (!url || url !== url.trim() || !/^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9_-]+\/fire$/.test(url)
    || !token || token !== token.trim() || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) return null;
  return { url, token };
}
