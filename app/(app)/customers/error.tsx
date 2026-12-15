"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { RouteError } from "@/components/mgr/route-error";
import { CUSTOMER_SHEET_PARAM, sheetHref, sheetId } from "@/lib/mgr/order-sheet";

export default function CustomersError({ error, retry }: { error: Error; retry: () => void }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const detail = pathname !== "/customers" || sheetId(search.get(CUSTOMER_SHEET_PARAM) ?? undefined);
  const customerListHref = detail ? sheetHref("/customers", search.toString(), CUSTOMER_SHEET_PARAM, null) : undefined;
  return <RouteError error={error} retry={retry} customerListHref={customerListHref} />;
}
