-- An Admin may start over a QuickBooks push that MGR knows it never sent, and choose the customer,
-- items, sales tax and payment options again.
--
-- That happens when a company already got this document before: MGR looks for that copy first, and
-- sends nothing while QuickBooks does not answer or the copy does not match. A push whose answer was
-- lost after a send may be in QuickBooks, so it can only be retried.

alter table public.qbo_pushes add column never_sent boolean not null default false;
comment on column public.qbo_pushes.never_sent is
  'True while MGR knows it sent QuickBooks nothing for this push. False means it may have, as for every push from before this column.';

-- start_qbo_push records never_sent on the new push and returns it as neverSent. mayPost, which was
-- worked out at the end, is now its opposite. Everything else in it stays as installed.
do $migration$
declare
  definition text := pg_get_functiondef('public.start_qbo_push(uuid,uuid,text,uuid,jsonb,boolean)'::regprocedure);
  pending_result text := $old$'taxInput',v_push.local_snapshot->'taxInput');$old$;
  push_columns text := $old$request_body,local_snapshot,attempt_reason,supersedes_push_id)$old$;
  push_values text := $old$'taxInput',v_tax_input),v_reason,v_previous.id)$old$;
  new_result text := $old$'status',v_push.status,'taxInput',v_tax_input);$old$;
  may_post text := $old$jsonb_build_object('mayPost',
    -- Without mayPost the caller looks for the document in QuickBooks before sending one. A company
    -- change clears qbo_invoice_id but keeps qbo_pushes, so after a return to an earlier company
    -- only the history says that company was already sent this document.
    v_inv.qbo_invoice_id is not null or not exists (select 1 from public.qbo_pushes sent
      where sent.brewery_id=p_brewery and sent.invoice_id=p_invoice and sent.realm_id=v_conn.realm_id and sent.status='pushed'))$old$;
  part text;
begin
  foreach part in array array[pending_result, push_columns, push_values, new_result, may_post] loop
    if (length(definition) - length(replace(definition, part, ''))) / length(part) <> 1 then
      raise exception 'start_qbo_push changed: %', part;
    end if;
  end loop;
  definition := replace(definition, pending_result, $new$'taxInput',v_push.local_snapshot->'taxInput','neverSent',v_push.never_sent);$new$);
  definition := replace(definition, push_columns, $new$request_body,local_snapshot,attempt_reason,supersedes_push_id,never_sent)$new$);
  definition := replace(definition, push_values, $new$'taxInput',v_tax_input),v_reason,v_previous.id,
    -- never_sent: this company already got the document, so the caller first looks for that copy and
    -- has sent nothing yet. A company change clears qbo_invoice_id but keeps qbo_pushes, so after a
    -- return to an earlier company only the history says so.
    v_inv.qbo_invoice_id is null and exists (select 1 from public.qbo_pushes sent
      where sent.brewery_id=p_brewery and sent.invoice_id=p_invoice and sent.realm_id=v_conn.realm_id and sent.status='pushed'))$new$);
  definition := replace(definition, new_result, $new$'status',v_push.status,'taxInput',v_tax_input,'neverSent',v_push.never_sent);$new$);
  execute replace(definition, may_post, $new$jsonb_build_object('mayPost',not v_push.never_sent)$new$);
end $migration$;

-- The server calls this right before it sends a push with neverSent. The update waits for a start-over
-- in flight, and then finds no pending push, so nothing is sent for an attempt that was closed.
create function public.begin_qbo_push_send(p_brewery uuid, p_push uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.actor_has_staff_roles(p_brewery, p_actor, array['admin','sales']::public.staff_role[])
    then raise insufficient_privilege using message = 'permission denied'; end if;
  update public.qbo_pushes set never_sent = false
    where id = p_push and brewery_id = p_brewery and status = 'pending';
  if not found then
    raise exception 'This push was already finished or started over, so this attempt sent nothing. Refresh the page.' using errcode = 'MG409';
  end if;
end $$;
revoke all on function public.begin_qbo_push_send(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.begin_qbo_push_send(uuid, uuid, uuid) to service_role;

-- Closes the push as failed, so the document takes a corrected push with new choices. The row lock
-- waits for begin_qbo_push_send and then sees never_sent is false: that send goes ahead, and the
-- start-over is refused.
create function public.start_over_invoice_push(p_brewery uuid, p_invoice uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_push public.qbo_pushes; v_replay jsonb;
begin
  v_actor := private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'start_over_invoice_push', p_request_id,
    jsonb_build_object('invoiceId', p_invoice));
  if v_replay is not null then return v_replay; end if;
  select * into v_push from public.qbo_pushes
    where invoice_id = p_invoice and brewery_id = p_brewery and status = 'pending' for update;
  if not found then
    raise exception 'No QuickBooks push is waiting. Refresh the page.' using errcode = 'MG409';
  end if;
  if not v_push.never_sent then
    raise exception 'MGR may already have sent this push to QuickBooks, so it cannot start over. Retry the push.' using errcode = 'MG409';
  end if;
  return private.complete_command_request(p_request_id, public.finish_qbo_push(p_brewery, v_push.id, v_actor,
    'push_failed', null, 'Started over, nothing was sent to QuickBooks', '{}', v_push.finish_request_id));
end $$;
revoke all on function public.start_over_invoice_push(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.start_over_invoice_push(uuid, uuid, uuid) to authenticated;

-- The push facts every invoice reader may see, Warehouse included, although only Admin and Sales read
-- qbo_pushes. New here: never_sent, for a pending push. An invoice with no pending or successful push
-- has no row. A new result column needs a drop.
drop function public.invoice_push_facts(uuid, uuid[]);
create function public.invoice_push_facts(p_brewery uuid, p_invoices uuid[])
returns table (invoice_id uuid, has_pending_push boolean, was_pushed boolean, never_sent boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse']::public.staff_role[]);
  return query select p.invoice_id, bool_or(p.status = 'pending'), bool_or(p.status = 'pushed'),
      bool_or(p.status = 'pending' and p.never_sent)
    from public.qbo_pushes p
    where p.brewery_id = p_brewery and p.invoice_id = any(p_invoices) and p.status in ('pending','pushed')
    group by p.invoice_id;
end $$;
revoke all on function public.invoice_push_facts(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.invoice_push_facts(uuid, uuid[]) to authenticated;
