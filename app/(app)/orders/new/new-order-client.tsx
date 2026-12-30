"use client";

import { E } from "@/components/mgr/e";
import { QueryFeedback } from "@/components/mgr/query-feedback";
import { useCommandQuery } from "@/components/mgr/query-provider";
import { toSkuOptions } from "@/lib/order-form-rules";
import { OrderForm, type CustomerOption, type LocationOption, type SkuRow } from "../order-form";

export function NewOrderClient({ timeZone, customerId, canCreateCustomer = false }: { timeZone: string; customerId?: string; canCreateCustomer?: boolean }) {
  const customers = useCommandQuery<CustomerOption[]>("list_customers", { includeShipTos: true });
  const locations = useCommandQuery<LocationOption[]>("list_locations", {});
  const skus = useCommandQuery<SkuRow[]>("list_skus", { active: true });
  // Its portal fulfillment warehouse is Source's starting choice among several locations (#1506).
  const brewery = useCommandQuery<{ portal_fulfillment_location_id: string | null; fractional_order_quantities: boolean }>("get_brewery", {});
  // Available stock only informs the seller and no save needs it, so a slow or failed read does not hold up the form.
  const atp = useCommandQuery<{ sku_id: string; qty: number }[]>("get_atp", {});
  const error = customers.error ?? locations.error ?? skus.error ?? brewery.error ?? atp.error;
  const paused = customers.isPaused || locations.isPaused || skus.isPaused || brewery.isPaused || atp.isPaused;
  const fetching = customers.isFetching || locations.isFetching || skus.isFetching || brewery.isFetching || atp.isFetching;
  const retry = () => { void customers.refetch(); void locations.refetch(); void skus.refetch(); void brewery.refetch(); void atp.refetch(); };
  if (!customers.data || !locations.data || !skus.data || !brewery.data) return <>
    {E.hd("New order")}
    <QueryFeedback timeZone={timeZone} error={error} loading="Loading order options" paused={paused} retry={retry} />
  </>;
  // Until stock has loaded it has no age, and its 0 would hide how old the lists on the form are.
  const updatedAt = Math.min(customers.dataUpdatedAt, locations.dataUpdatedAt, skus.dataUpdatedAt, brewery.dataUpdatedAt, atp.data ? atp.dataUpdatedAt : Infinity);
  const fractional = brewery.data.fractional_order_quantities;
  return <OrderForm timeZone={timeZone} canCreateCustomer={canCreateCustomer} linkedCustomerId={customerId} fulfillmentLocationId={brewery.data.portal_fulfillment_location_id}
    feedback={<QueryFeedback timeZone={timeZone} showCheckedAt={false} error={error} fetching={fetching} paused={paused} updatedAt={updatedAt} retry={retry} />}
    customers={customers.data} locations={locations.data} skus={toSkuOptions(skus.data, fractional)} fractional={fractional} atp={atp.data}
  />;
}
