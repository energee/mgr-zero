-- Work that came back after it was finished, such as an order to pick again, never
-- reminded anyone in Slack: its old message kept saying Resolved (#2797).
--
-- The worker now records what it showed, so a delivery row can be trusted:
--   a message id     means Slack shows a message that reads as due;
--   no message id    means Slack shows nothing, or a message that reads Resolved.
-- Work that comes back therefore only puts its deliveries back to waiting. The worker
-- edits the message that still reads as due, or posts a new one, because editing a
-- Resolved message would alert nobody. It still checks quiet hours, mutes and access.

-- Copied from 00001_baseline.sql. New: a reopened occurrence takes the current wording,
-- and its deliveries go back to waiting.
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
      set state = 'active', resolved_at = null, updated_at = now(),
          due_at = excluded.due_at, urgency = excluded.urgency, payload = excluded.payload
      where notification_occurrences.state <> 'active'
    -- A row that was updated, not inserted, carries the updating transaction in xmax.
    returning id, xmax <> 0 as reopened
  ), requeued as (
    update public.notification_deliveries d
      -- Keep a later time: a snooze, or the wait Slack asked for.
      set state = 'queued', next_attempt_at = greatest(d.next_attempt_at, p_now), attempt_count = 0,
          last_error_code = null, resolved_at = null, updated_at = now()
      from changed c
      -- A worker holds a leased delivery. Its result, or the end of its lease, settles it.
      where c.reopened and d.occurrence_id = c.id and d.state <> 'leased'
  )
  select count(*) into n from changed;
  return n;
end $$;

-- Copied from 00001_baseline.sql. New: it leaves a leased delivery to its worker. It used
-- to suppress one whose first message was being sent, so that message was never recorded
-- and read as due for good. The next scan resolves it.
--
-- Scheduled catch-up scan for one brewery: upsert current occurrences, resolve stale ones
-- (suppress their queued deliveries, flag sent ones for a resolved update), create the
-- 08:00/12:00 digest occurrences for every window already open today (missed windows
-- recover), then fan out. Never posts a message.
create or replace function public.scan_chat_notification_occurrences(p_brewery uuid, p_now timestamptz) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.breweries; v_up int; v_res int; v_del int; v_dig int := 0; n int;
        v_local timestamp; v_date date; v_t time; w record;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'permission denied: internal job only' using errcode = '42501';
  end if;
  select * into b from public.breweries where id = p_brewery;
  if not found then return jsonb_build_object('upserted', 0, 'resolved', 0, 'deliveries', 0, 'digests', 0); end if;

  v_up := public.chat_upsert_occurrences(p_brewery, p_now, null);

  with current as (
    select c.reason || ':' || c.subject_id || ':' || c.source_version as k
      from public.scan_chat_today_candidates(p_brewery, p_now) c
  ), stale as (
    update public.notification_occurrences o
      set state = 'resolved', resolved_at = p_now, updated_at = now()
      where o.brewery_id = p_brewery and o.state = 'active' and o.reason <> 'operations_digest'
        and o.semantic_key not in (select k from current)
      returning o.id
  )
  select count(*) into v_res from stale;

  v_local := p_now at time zone b.timezone; v_date := v_local::date; v_t := v_local::time;
  update public.notification_occurrences
    set state = 'resolved', resolved_at = p_now, updated_at = now()
    where brewery_id = p_brewery and reason = 'operations_digest' and state = 'active'
      and (due_at at time zone b.timezone)::date < v_date;
  for w in select * from (values ('morning', time '08:00'), ('midday', time '12:00')) as t(name, starts) loop
    if v_t >= w.starts then
      insert into public.notification_occurrences
        (brewery_id, reason, subject_type, subject_id, source_version, occurred_at, owner_query, due_at, urgency, payload, semantic_key)
      select p_brewery, 'operations_digest', 'digest', d.id::text, w.name, p_now, 'digest',
             (v_date + w.starts) at time zone b.timezone, 'normal',
             jsonb_build_object('window', w.name, 'local_date', v_date),
             'operations_digest:' || d.id || ':' || v_date || ':' || w.name
        from public.notification_destinations d
        join public.chat_installations i on i.id = d.installation_id and i.state = 'active'
        where d.brewery_id = p_brewery and d.kind = 'private_channel' and d.state = 'active'
      on conflict (brewery_id, semantic_key) do nothing;
      get diagnostics n = row_count;
      v_dig := v_dig + n;
    end if;
  end loop;
  insert into public.notification_deliveries
    (brewery_id, occurrence_id, destination_id, installation_id, provider, semantic_key, next_attempt_at)
  select o.brewery_id, o.id, d.id, i.id, i.provider, o.semantic_key || ':' || d.id, o.due_at
    from public.notification_occurrences o
    join public.notification_destinations d on d.id = o.subject_id::uuid and d.state = 'active'
    join public.chat_installations i on i.id = d.installation_id and i.state = 'active'
    where o.brewery_id = p_brewery and o.reason = 'operations_digest' and o.state = 'active'
  on conflict (brewery_id, semantic_key) do nothing;

  update public.notification_deliveries dl
    set state = 'suppressed', resolved_at = p_now, lease_expires_at = null, updated_at = now()
    from public.notification_occurrences o
    where dl.occurrence_id = o.id and o.brewery_id = p_brewery and o.state = 'resolved'
      and dl.state in ('queued', 'retrying') and dl.provider_message_id is null;
  -- sent messages get one resolved update: re-queue them keeping the message id
  update public.notification_deliveries dl
    set state = 'queued', next_attempt_at = p_now, resolved_at = p_now, updated_at = now()
    from public.notification_occurrences o
    where dl.occurrence_id = o.id and o.brewery_id = p_brewery and o.state = 'resolved'
      and dl.state in ('sent', 'updated') and dl.resolved_at is null;

  v_del := public.chat_fanout_deliveries(p_brewery, p_now, null);
  return jsonb_build_object('upserted', v_up, 'resolved', v_res, 'deliveries', v_del, 'digests', v_dig);
end $$;

-- The worker found this work finished. The scan may not have seen that yet, and if the
-- work comes back first, only a resolved occurrence can be reopened. Callers run this
-- before they lock the delivery, the order in which the scan locks the two tables.
create function private.resolve_delivery_occurrence(p_delivery uuid) returns void
language sql set search_path = '' as $$
  update public.notification_occurrences o set state = 'resolved', resolved_at = now(), updated_at = now()
    from public.notification_deliveries d
    where d.id = p_delivery and o.id = d.occurrence_id and o.state = 'active';
$$;
revoke all on function private.resolve_delivery_occurrence(uuid) from public, anon, authenticated, service_role;

-- Copied from 00001_baseline.sql. New: p_resolved, whether the message now reads
-- Resolved. A new argument needs a new function; the default keeps the old call working.
drop function public.complete_chat_delivery(uuid, timestamptz, text, text);
create function public.complete_chat_delivery(p_delivery uuid, p_lease timestamptz, p_conversation_id text, p_message_id text, p_resolved boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.notification_deliveries;
begin
  if p_resolved then perform private.resolve_delivery_occurrence(p_delivery); end if;
  d := public.chat_take_lease(p_delivery, p_lease);
  update public.notification_deliveries
    set state = case when d.provider_message_id is null then 'sent' else 'updated' end,
        provider_conversation_id = case when not p_resolved then p_conversation_id end,
        provider_message_id = case when not p_resolved then p_message_id end,
        resolved_at = case when p_resolved then now() end,
        sent_at = case when d.provider_message_id is null then now() else sent_at end,
        lease_expires_at = null, last_error_code = null, updated_at = now()
    where id = d.id;
end $$;
revoke all on function public.complete_chat_delivery(uuid, timestamptz, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.complete_chat_delivery(uuid, timestamptz, text, text, boolean) to service_role;

-- Copied from 00001_baseline.sql. New: work the worker found finished before the first
-- send resolves its occurrence.
create or replace function public.suppress_chat_delivery(p_delivery uuid, p_lease timestamptz, p_state text, p_error_code text) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.notification_deliveries;
begin
  if p_state not in ('suppressed', 'terminal') then raise exception 'invalid delivery outcome %', p_state; end if;
  if p_error_code = 'resolved' then perform private.resolve_delivery_occurrence(p_delivery); end if;
  d := public.chat_take_lease(p_delivery, p_lease);
  update public.notification_deliveries
    set state = p_state, last_error_code = p_error_code, resolved_at = coalesce(resolved_at, now()),
        lease_expires_at = null, updated_at = now()
    where id = d.id;
end $$;
