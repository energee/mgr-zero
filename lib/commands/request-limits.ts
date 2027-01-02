/** Vercel refuses a request body over 4.5 MB before MGR sees it, with its own error page. This is lower, so
 * the caller gets MGR's error. It still fits a realistic 5,000-row CSV import. */
export const MAX_COMMAND_BODY_BYTES = 4 * 1024 * 1024;
