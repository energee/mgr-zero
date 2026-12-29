-- Work that came back after it was resolved, such as an order to pick again, never
-- reminded anyone in Slack: its old message kept saying Resolved (#2797).
--
-- Copied from 00001_baseline.sql. New: when an occurrence becomes active again, its
-- finished deliveries go back to waiting. The worker still checks quiet hours,
-- mutes and access before it sends.
--
-- Upserts active occurrences from the gated Today candidates. Semantic key:
-- reason:subject:source_version, so a repeated scan or a retry can never
-- duplicate one and a state change (new version) yields a new occurrence.
create or replace function public.chat_upsert_occurrences(p_brewery uuid, p_now timestamptz, p_subject_id text default null) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  with changed as (
    insert into public.notification_occurrences
      (brewery_id, reason, subject_type, subject_id, source_version, occurred_at, owner_query, due_at, urgency, payload, semantic_key)
    select c.brewery_id, c.reason, c.subject_type, c.subject_id, c.source_version, p_now,
           case c.reason when 'submitted_order' then 'orders' when 'pick_due' then 'picks'
                         when 'delivery_next' then 'deliveries' else 'fermentation' end,
           c.due_at,
           case when c.reason in ('submitted_order', 'fermentation_reading_overdue') then 'attention' else 'normal' end,
           jsonb_build_object('safe_label', c.safe_label, 'detail', c.detail, 'href', c.href,
                              'recipient_roles', to_jsonb(c.recipient_roles), 'assigned_user_id', c.assigned_user_id, 'due_at', c.due_at),
           c.reason || ':' || c.subject_id || ':' || c.source_version
      from public.scan_chat_today_candidates(p_brewery, p_now) c
      where p_subject_id is null or c.subject_id = p_subject_id
    on conflict (brewery_id, semantic_key) do update
      set state = 'active', resolved_at = null, updated_at = now()
      where notification_occurrences.state <> 'active'
    -- A row that was updated, not inserted, carries the updating transaction in xmax.
    returning id, xmax <> 0 as reopened
  ), requeued as (
    update public.notification_deliveries d
      set state = 'queued', next_attempt_at = p_now, attempt_count = 0, last_error_code = null,
          -- Dropping the message id makes the worker post a new message: editing an old one
          -- alerts nobody. A message Slack was never told to resolve still reads as due, so keep it.
          provider_conversation_id = case when d.state in ('queued', 'retrying') then d.provider_conversation_id end,
          provider_message_id = case when d.state in ('queued', 'retrying') then d.provider_message_id end,
          sent_at = case when d.state in ('queued', 'retrying') then d.sent_at end,
          resolved_at = null, updated_at = now()
      from changed c
      -- A worker holds a leased delivery, and Slack refused a terminal one for good.
      where c.reopened and d.occurrence_id = c.id
        and d.resolved_at is not null and d.state not in ('leased', 'terminal')
  )
  select count(*) into n from changed;
  return n;
end $$;
