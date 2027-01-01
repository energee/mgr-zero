// components/mgr/views/queue-table.tsx — Today and Work share a dense desktop
// table and wrapping phone rows. Record and action keep their own space;
// state, counterparty and dates remain readable without opening the record.
// The query owns ordering. Order rows open the existing order sheet.
import { BeerIcon, DeliveryTruck01Icon, Invoice01Icon, Package01Icon, Route01Icon, TaskDone01Icon, ThermometerIcon } from "@hugeicons/core-free-icons";
import { E, RowMedia } from "@/components/mgr/e";
import { SheetLink } from "@/components/mgr/order-sheet-link";
import { ORDER_SHEET_PARAM } from "@/lib/mgr/order-sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { TodayIcon, TodayRowView } from "@/lib/mgr/today-view";

export const QUEUE_ICON: Record<TodayIcon, typeof Package01Icon> = {
  package: Package01Icon, truck: DeliveryTruck01Icon, route: Route01Icon,
  thermo: ThermometerIcon, beer: BeerIcon, task: TaskDone01Icon, invoice: Invoice01Icon,
};

/** A queue row: Today's display fields, without the due instant it sorts by. */
export type QueueRow = Omit<TodayRowView, "dueAt">;

export function QueueTable({ rows, linkRows }: { rows: QueueRow[]; linkRows?: boolean }) {
  // Columns appear only when some row fills them.
  const counterparties = rows.some((row) => row.customer || row.supplier);
  const suppliers = rows.some((row) => row.supplier);
  const details = rows.some((row) => row.detail);
  const states = rows.some((row) => row.state || row.overdue);
  const ships = rows.some((row) => row.ships);
  const amounts = rows.some((row) => row.amount);
  return (
    <div className="min-w-0 shrink-0">
    <Table className="max-[20rem]:block [&_td]:py-2 md:[&_td]:py-1 [&_th]:h-8">
      <TableHeader className="max-md:sr-only">
        <TableRow>
          <TableHead />
          <TableHead>Item</TableHead>
          {counterparties && <TableHead className="max-md:hidden">{suppliers ? "Customer or supplier" : "Customer"}</TableHead>}
          {states && <TableHead className="max-md:hidden">State</TableHead>}
          {ships && <TableHead className="max-md:hidden">Ships</TableHead>}
          {amounts && <TableHead className="text-right max-md:hidden">Amount</TableHead>}
          {details && <TableHead className="max-md:hidden">Detail</TableHead>}
          <TableHead><span className="sr-only">Action</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="max-[20rem]:block">
        {rows.map((row) => (
          // At large text sizes put the action under the record, not beside a one-letter column.
          <TableRow key={row.key} className="relative max-[20rem]:grid max-[20rem]:grid-cols-[auto_minmax(0,1fr)]">
            <TableCell className="w-8 pr-0 max-[20rem]:w-auto max-[20rem]:pl-0!"><span className="flex"><RowMedia icon={row.icon ? QUEUE_ICON[row.icon] : undefined} cls={row.warning ? "w" : ""} /></span></TableCell>
            <TableCell className="w-full max-w-0 whitespace-normal break-words max-[20rem]:max-w-none max-[20rem]:px-2 md:w-auto md:max-w-sm md:truncate" title={[row.title, row.customer, row.supplier, row.state, row.ships, row.amount, row.detail].filter(Boolean).join(" · ")}>
              {/* A live order row opens the order sheet from anywhere on the line; the verb sits above that cover. */}
              {linkRows && row.orderId
                ? <SheetLink param={ORDER_SHEET_PARAM} id={row.orderId} className="font-medium after:absolute after:inset-0">{row.title}</SheetLink>
                : <span className="font-medium">{row.title}</span>}
              <span className="mt-1 flex flex-col gap-1 text-muted-foreground md:hidden">
                {row.customer && <span>{row.customer}</span>}
                {row.supplier && <span>{row.supplier}</span>}
                {(row.state || row.overdue) && <span className="flex flex-wrap gap-1.5">{row.state && E.status(row.state)}{row.overdue && E.status("Overdue", "w")}</span>}
                {row.ships && <span>Ships {row.ships}</span>}
                {row.amount && <span>{row.amount}</span>}
                {row.detail && <span>{row.detail}</span>}
              </span>
            </TableCell>
            {counterparties && <TableCell className="max-w-48 truncate max-md:hidden" title={row.customer || row.supplier}>{row.customer || row.supplier}</TableCell>}
            {states && (
              <TableCell className="max-md:hidden">
                <span className="inline-flex gap-1.5">{row.state && E.status(row.state)}{row.overdue && E.status("Overdue", "w")}</span>
              </TableCell>
            )}
            {ships && <TableCell className="whitespace-nowrap max-md:hidden">{row.ships}</TableCell>}
            {amounts && <TableCell className="whitespace-nowrap text-right tabular-nums max-md:hidden">{row.amount}</TableCell>}
            {details && <TableCell className="w-full max-w-0 truncate text-muted-foreground max-md:hidden" title={row.detail}>{row.detail}</TableCell>}
            <TableCell className="relative z-10 text-right max-[20rem]:col-start-2 max-[20rem]:pt-0! max-[20rem]:pl-2 max-[20rem]:text-left max-md:align-top">
              {row.verb
                ? E.act(E.verb(row.verb, row.title), row.tone ?? "primary", linkRows ? row.href : undefined, undefined, undefined, "max-md:h-auto max-md:min-h-7 max-md:max-w-28 max-md:whitespace-normal")
                : row.trailing && <span className="text-muted-foreground">{row.trailing}</span>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
    </div>
  );
}
