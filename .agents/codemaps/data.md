# Data map

Which tables and views exist, by domain. Checked against the migrations on 2026-12-25;
nothing regenerates it. Column shapes: `lib/supabase/database.generated.ts`. Table
design: `.agents/superpowers/specs/2026-08-31-mgr-schema-design.md`; reasons:
`.agents/superpowers/specs/2026-08-31-mgr-schema-decisions.md`. Data rules are iron
rules 2, 3 and 5 in `.agents/ARCHITECTURE.md`.

## Tables by domain

```
tenancy     breweries brewery_users customer_users brewery_counters
            private.{invite_requests,command_requests,command_admissions,
            masquerade_sessions,masquerade_commands}
catalog     brands styles formats format_components format_bom skus catalog_categories
            brand_approvals cola_label_images price_groups price_group_barcodes sale_channels
            channel_prices releases
customers   customers ship_tos qbo_customer_decisions qbo_customer_snapshots
stock       locations bins inventory_movements lots transfers stock_transfers stock_transfer_lines
orders      orders order_lines order_deposit_lines order_events allocations shipments deliveries routes
            invoices invoice_lines invoice_questions invoice_payments invoice_payment_voids
            private.{order_email_deliveries,portal_order_quotes}
purchasing  vendors materials material_lots material_movements material_contracts
            material_counts material_count_lines purchase_orders purchase_order_lines
            receipts receipt_lines
production  recipes recipe_versions recipe_ingredients recipe_water_additions water_profiles
            batches batch_additions brew_records brew_pulls vessels vessel_occupancies
            fermentation_readings fermentation_reading_voids volume_adjustments
            volume_adjustment_reclassifications
packaging   packaging_runs packaging_run_outputs packaging_run_consumptions
            packaging_material_actuals packaging_material_records packaging_output_corrections
kegs/tap    keg_pools keg_events tap_intervals taproom_counts taproom_count_lines taproom_pars
pos         pos_connections pos_locations pos_location_mapping_history pos_item_mappings pos_sales
            pos_sale_expectations pos_sales_coverage pos_menus pos_menu_lines
            pos_catalog_items pos_catalog_variations pos_catalog_ownership
compliance  report_filings report_basis_amendments reporting_basis_corrections
            brewery_state_licenses state_registrations
integration qbo_connections qbo_pushes
            private.{integration_tokens,qbo_receipt_bills,qbo_oauth_intents,qbo_connection_events,
            qbo_invoice_sync_batches,brewery_typesafe_keys,material_kind_suggestions}
            private.square_{oauth_intents,disconnects,catalog_syncs,sales_syncs,order_snapshots,
            publications,menu_publications,publication_events}
chat        chat_installations chat_user_links chat_action_intents chat_callback_receipts
            notification_{occurrences,deliveries,destinations,preferences}, the chat_sdk schema
ask-mgr     private.{chat_conversations,chat_messages,command_previews}
agents      agent_sessions agent_session_steps agent_session_notes agent_proposals
            private.{slack_bot_settings,slack_messages,slack_posts,slack_agent_runs,
            slack_agent_grants,slack_proposal_permits}
```

## Key relationships

```
breweries 1─* every tenant table; FKs are composite (x_id, brewery_id) → no cross-tenant joins
brands 1─* skus *─1 formats ; a poured format belongs to one price group ; formats *─* materials via format_bom
recipes 1─* recipe_versions 1─* batches 1─* vessel_occupancies *─1 vessels
vessel_occupancies 1─* packaging_runs 1─1 lots ; packaging_runs 1─* packaging_run_outputs
orders 1─* order_lines 1─* allocations ; orders 1─* shipments 1─1 invoices
inventory_movements: bin-grain ledger (sku × location × bin × lot × sale_channel), self-FKs for compensation/correction
material_movements:  material ledger (material × lot × bin)
```

## Views (read models)

```
stock       on_hand bin_on_hand lot_on_hand atp bin_move_stock inventory_value sku_inventory_value
materials   material_{on_hand,bin_on_hand,lot_on_hand,lot_bin_on_hand,on_order,requirements,
            last_cost,unit_costs,receipt_costs} label_needs sku_packaging_materials
kegs        keg_{bin_on_hand,bin_totals,customer_balances,deposit_balances,fleet_totals,
            location_shortages,loss_rates}
orders      invoice_totals invoice_lines_with_returns order_line_cogs refused_delivery_returns
            route_loads sku_prices
purchasing  po_open_balances contract_balances vendor_lead_times vendor_receipt_date_discrepancies
production  occupancy_volumes vessel_contents product_volume_requirements packaging_run_requirements
            packaging_run_yields projected_batch_packaging_units release_batch_skus
            recipe_version_costs format_volumes
taproom     taproom_replenishment tapped_stock pos_unmapped_items selling_pos_catalog_variations
buyers      portal_{brewery,customers,orders,order_events,shipments,schedule,invoices,keg_deposits,
            sku_prices}
staff       staff_brewery
```
