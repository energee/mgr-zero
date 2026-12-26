// JSON-returning RPC contracts: generated Postgres types only describe these as
// Json. Keep these shapes beside the database boundary, shared by every caller.
import type { Database } from "./database.generated";
import type { TaproomCountSnapshot } from "@/lib/mgr/taproom-count-state";
import type { CommandPreview } from "@/lib/commands/registry";
import type { SlackBotSettings } from "@/lib/commands/chat";

// A saved count line's effective ledger movement type; null when the line matched stock.
export type TaproomLineMovementType = Database["public"]["Enums"]["movement_type"] | null;

type Row<Name extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][Name]["Row"];
// movement_id is the keg an empty kick took out of stock: null when a partly
// full or guest keg came off, or MGR had no such keg to remove.
type ClosedTap = Row<"tap_intervals"> & { movement_id: string | null };
export type TaproomCount = {
  id: string; root_id: string; effective_id: string; location_id: string;
  counted_on: string; observed_at: string; counted_by: string; created_at: string;
  prior_count_id: string | null; corrected_at: string | null; corrected_by: string | null;
  correction_reason: string | null; correction_eligible: boolean;
  lines: (Row<"taproom_count_lines"> & {
    bbl: number | null; movement_type: TaproomLineMovementType; effective_line_id: string; corrects_line_id: string | null; bin_name: string | null; sku_name: string | null; lot_code: string | null;
  })[];
};

// record_invoice_payment and void_invoice_payment: the payment, its invoice, and
// the signed balance after the write (total minus live credits and unvoided payments).
type InvoicePaymentResult = { paymentId: string; invoiceId: string; balanceCents: number };
type SlackIndicator = { channel: string; thread: string };

export type RpcResults = {
  get_packaging_run_lot: Pick<Row<"lots">, "id" | "code" | "packaged_on" | "best_by"> | null;
  get_batch_volume_balance: { baselineBbl: number; packagedBbl: number; attributedBbl: number; residualBbl: number };
  get_slack_bot_settings: SlackBotSettings;
  set_slack_bot_settings: SlackBotSettings;
  list_slack_messages: { messageId: string; ts: string; thread_ts: string; user: string; text: string }[];
  reserve_slack_post: { id: string; channel: string; thread: string; ts: string };
  reserve_slack_outcome: { id: string; channel: string; thread: string; text: string } | null;
  reserve_slack_run_notice: { id: string; channel: string; thread: string } | null;
  slack_routine_step: {
    messageId: string; thread: string; proposalId: string | null; featureIssue: number | null;
    indicator?: SlackIndicator;
    proposal?: { id: string; expiresAt: string };
    messages?: NonNullable<RpcResults["claim_slack_run"]>["messages"];
  };
  claim_slack_run: { id: string; indicator?: SlackIndicator; messages: { messageId: string | null; ts: string; user: string; text: string; context: boolean }[] } | null;
  claim_slack_routine: { id: string } | { waitMs: number } | null;
  lease_slack_grant: { accessToken: string } | { lease: string; refreshToken: string | null } | null;
  get_keg_report_aging: {
    aging: { bucket: string; kegs: number; deposit_cents: number }[];
    bySize: { pool_id: string; keg_size: string; qty: number }[];
    customers: { customer_id: string; name: string; over_90: number; oldest_at: string }[];
    customerNames: { id: string; name: string }[];
    lost: { customer_id: string; pool_id: string; keg_size: string; qty: number }[];
  };
  create_order: { order_id: string };
  create_stock_transfer: { transfer_id: string };
  import_csv_row: { status: string };
  find_chat_oauth_intent: import("@/lib/chat/oauth").Intent | null;
  get_chat_installation_lifecycle: { state: string; external_installation_id: string } | null;
  begin_chat_installation: { installation_id: string };
  begin_chat_reauthorization: { installation_id: string };
  activate_chat_installation: { installation_id: string; replayed: boolean };
  get_chat_delivery_context: import("@/lib/chat/jobs").DeliveryContext | null;
  get_chat_home_items: import("@/lib/chat/jobs").Occurrence[] | null;
  get_chat_integration_health: import("@/lib/commands/chat").ChatHealth;
  record_chat_callback_receipt: { receipt_id: string; installation_id: string; brewery_id: string; disposition: string; duplicate: boolean; result: RpcResults["consume_chat_action_intent"] | null } | null;
  consume_chat_action_intent: { disposition: string; intentId?: string; quietHours?: { start: string | null; end: string | null; timezone: string | null } };
  start_qbo_push: import("@/lib/qbo").QboPushStart;
  record_invoice_payment: InvoicePaymentResult;
  void_invoice_payment: InvoicePaymentResult;

  get_taproom_count_snapshot: TaproomCountSnapshot;
  get_taproom_count: TaproomCount;
  record_taproom_count: TaproomCount;
  correct_taproom_count: TaproomCount;
  tap_keg: Row<"tap_intervals">;
  kick_keg: ClosedTap;
  swap_keg: { outgoing: ClosedTap; incoming: Row<"tap_intervals"> };
  preview_inventory_movement: CommandPreview;
  upsert_format: Row<"formats">;
  create_sku: Row<"skus">;
  update_sku: Row<"skus">;
  upsert_ship_to: Row<"ship_tos">;
  claim_invite_request: { email: string; authToken: string; userId: string | null; state: string };
};
