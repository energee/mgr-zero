import { EntrySurface } from "@/components/mgr/entry-surface";
import { EntryView } from "@/components/mgr/views/entry";
import { expiredInviteModel } from "@/lib/mgr/entry-view";

export const metadata = { title: expiredInviteModel.title };

export default function InviteExpiredPage() {
  return <EntrySurface>
    <EntryView model={expiredInviteModel} primaryHref="/reset" secondaryHref="/login" />
  </EntrySurface>;
}
