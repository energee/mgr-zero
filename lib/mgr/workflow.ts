/** Advisory facts from one authorized read, never authorization to write.
 * State and blocker codes are stable across audience-specific wording. */
export type WorkflowDecision = {
  state: string;
  attention?: string[];
  actions?: { command: string; label: string; blockedBy?: string }[];
  recovery?: string;
};
