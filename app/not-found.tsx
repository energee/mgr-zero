import { EntrySurface } from "@/components/mgr/entry-surface";
import { EntryView } from "@/components/mgr/views/entry";
import { pageNotFoundModel } from "@/lib/mgr/entry-view";

export const metadata = { title: "Not found" };

export default function NotFound() {
  return <EntrySurface>
    <EntryView model={pageNotFoundModel} primaryHref="/" />
  </EntrySurface>;
}
