// components/mgr/views/work.tsx — full-list navigation above the independent
// queue filters. The live adapter owns filter persistence.
"use client";
import { useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { QueueTable } from "./queue-table";
import { WorkKindTabs } from "./work-kind-tabs";
import { filterWorkRows, workEmpty, WORK_FILTER_LABELS, type WorkViewModel } from "@/lib/mgr/work-view";

export function WorkView({
  model,
  createAction,
  chip,
  onChip,
}: {
  model: WorkViewModel;
  createAction?: ReactNode;
  chip?: string;
  onChip?: (value: string) => void;
}) {
  const [localChip, setLocalChip] = useState(model.workChips[model.workChipIndex]);
  // A stale remembered choice falls back to the first available filter.
  const wanted = chip ?? localChip;
  const selected = model.workChips.includes(wanted) ? wanted : model.workChips[0];
  const rows = filterWorkRows(model, selected);
  function changeChip(value: string) {
    if (!model.workChips.includes(value)) return;
    (onChip ?? setLocalChip)(value);
  }
  const newOrder = createAction !== undefined ? createAction : E.btn("New order", "g");
  const emptyAction = model.rows.length === 0 && (selected === "all" || selected === "orders") ? newOrder : undefined;
  const list = rows.length === 0 ? E.blank(workEmpty(selected), undefined, emptyAction) : <QueueTable rows={rows} linkRows />;
  return (
    <>
      {E.hd("Work", newOrder)}
      <WorkKindTabs chips={Object.keys(model.workHrefs)} current="all" hrefs={model.workHrefs} />
      {E.ttl("Queue", undefined, E.help("Only what needs attention, not every record.", "About Queue"))}
      <div data-work-filter className="flex flex-1 flex-col gap-3">
        {E.pick("Show", selected, model.workChips.map(value => ({ value, label: WORK_FILTER_LABELS[value] })), { onChange: changeChip, id: "work-filter" })}
        <section aria-label={WORK_FILTER_LABELS[selected]} className="flex flex-1 flex-col">{list}</section>
      </div>
    </>
  );
}
