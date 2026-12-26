// app/(app)/settings/ai/page.tsx — the Ask MGR model, the switch for
// outside agents, and material suggestions.
import { SettingsPageView } from "@/components/mgr/views/settings";
import { requireAdminContext } from "@/lib/brewery";
import { navTitle } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { getGatewayLanguageModels } from "@/lib/chat/models";
import type { TypeSafeKeyStatus } from "@/lib/mgr/settings-view";
import { AgentsSettingsForm } from "../agents-settings-form";
import { AiModelSettingsForm } from "../ai-model-settings-form";
import { SuggestionSettingsForm } from "../suggestion-settings-form";
import "@/lib/commands/all";

export const metadata = { title: navTitle("/settings/ai") };

export default async function AiAndAgentsPage() {
  const { ctx } = await requireAdminContext("AI and agents");
  const [row, ai, models, suggestions] = await Promise.all([
    runCommand("get_brewery", {}, ctx) as Promise<{ agents_enabled: boolean }>,
    runCommand("get_brewery_ai_model", {}, ctx) as Promise<{ model: string }>,
    getGatewayLanguageModels(),
    runCommand("get_brewery_suggestion_settings", {}, ctx) as Promise<TypeSafeKeyStatus>,
  ]);
  return <SettingsPageView path="/settings/ai">
    <AiModelSettingsForm current={ai.model} models={models} />
    <AgentsSettingsForm current={row.agents_enabled} />
    <SuggestionSettingsForm status={suggestions} />
  </SettingsPageView>;
}
