import { getCommandDefinition, listTools } from "@/lib/commands/registry";
import "@/lib/commands/all";

export type ApiOperation = {
  name: string;
  kind: "query" | "command";
  roles: string;
  scope: "tenant" | "pretenant";
  description: string;
  input: ReturnType<typeof listTools>[number]["inputSchema"];
};

/** A page of the reference (content/docs/api/<slug>.mdx): its slug, title,
 * and the names it claims. Ordered by match precedence, first rule wins —
 * `create_purchase_order` is purchasing rather than orders because purchasing
 * is listed first. content/docs/api/meta.json orders the pages for a reader;
 * the two orders are deliberately independent. */
export const API_AREAS = [
  { slug: "portal", title: "Customer portal", match: /^(portal_|get_portal_|list_portal_)/ },
  { slug: "compliance", title: "Compliance", match: /^(?!record_cellar_loss$).*(compliance|reporting_basis|brand_approval|cola|state_registration|state_license|list_lots|trace_lot|trace_material_lot|loss)/ },
  { slug: "purchasing", title: "Purchasing & materials", match: /^(?!.*packaging_).*(purchase_order|purchase_receipt|receipt_bill|qbo_purchase_account|vendor|material|label_needs|label_order|brand_label)/ },
  { slug: "production", title: "Production", match: /^(?!get_brand_recipe_cost$)(?!list_release_batches$).*(batch|brew_day|brew_record|cellar|vessel|fermentation|recipe|water_profile)/ },
  { slug: "catalog", title: "Catalog & pricing", match: /^(?!get_inventory_sku$)(?!set_pos_price_override$).*(product|sku|brand|price|catalog_categor|sale_channel|sales_channel|_releases?$|release_batches|release_shares|release_defaults|pallet_rules)/ },
  { slug: "packaging", title: "Packaging", match: /(packaging_|format|repack|occupanc)/ },
  { slug: "taproom", title: "Taproom & kegs", match: /(keg|taproom|_taps|tap_history|replenishment)/ },
  { slug: "delivery", title: "Delivery & routes", match: /(route|delivery|shipment|depart|refused)/ },
  { slug: "orders", title: "Orders & invoicing", match: /(order|invoice|pick|allocation|credit_memo|restock)/ },
  { slug: "customers", title: "Customers", match: /^(?!set_qbo_customer_mapping$)(?!list_qbo_customers$).*(customer|ship_to|portal_fulfillment|similar_names)/ },
  { slug: "inventory", title: "Inventory & locations", match: /^(?!list_pos_locations$)(?!(?:set|retire)_pos_location_mapping$)(?!.*_invitation$).*(movement|on_hand|atp|bin|location|count|inventory|transfer)/ },
  { slug: "team", title: "Team & brewery settings", match: /(agent_breweries|agent_proposal|agent_session|proposal_status|staff|team|invite|invitation|brewery|provision|first_run|operating_defaults|books_opened|import_csv|gravity_unit|qbo|square|pos_)/ },
  { slug: "today", title: "Today & notifications", match: /(today|work|notification|shortfall|search_entities|beer_overview|snooze|quiet_hours|chat|slack_bot|preview_command)/ },
] as const;

export type ApiAreaSlug = (typeof API_AREAS)[number]["slug"];

/** The area a name belongs to, or undefined when no rule claims it. */
export const areaOf = (name: string): ApiAreaSlug | undefined =>
  API_AREAS.find((a) => a.match.test(name))?.slug;

export function apiOperations(): ApiOperation[] {
  return listTools().map(({ name, kind, scope, description, inputSchema }) => {
    const definition = getCommandDefinition(name);
    if (!definition) throw new Error(`Missing registered operation: ${name}`);
    const { roles } = definition;
    return {
      name, kind, scope, description, input: inputSchema,
      roles: scope === "pretenant" ? "authenticated pre-tenant" : typeof roles === "string" ? roles : roles.join(", "),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export const operationsInArea = (slug: ApiAreaSlug) =>
  apiOperations().filter(o => areaOf(o.name) === slug);
