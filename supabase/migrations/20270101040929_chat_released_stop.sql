-- Leaving a stop for later deletes it. A completed stop stays on its route,
-- so its existing reminder should still say Resolved.
do $$
declare
  original text := pg_get_functiondef('public.get_chat_delivery_context(uuid,timestamptz)'::regprocedure);
  revised text;
begin
  revised := replace(original, $old$and c.assigned_user_id<>dest.user_id and l.linked_at<=d.sent_at
      and ('admin'=any(bu.roles) or bu.roles::text[] && c.recipient_roles)$old$,
    $new$and l.linked_at<=d.sent_at
      and case when c.subject_id is not null then
        c.assigned_user_id<>dest.user_id and ('admin'=any(bu.roles) or bu.roles::text[] && c.recipient_roles)
      when o.reason='delivery_next' then
        o.payload->>'assigned_user_id'=dest.user_id::text
        and ('admin'=any(bu.roles) or o.payload->'recipient_roles' ?| bu.roles::text[])
        and not exists (select 1 from public.deliveries stop
          where stop.brewery_id=d.brewery_id and stop.id=o.subject_id::uuid)
      else false end$new$);
  if revised = original then raise exception 'chat withdrawal rule not found'; end if;
  execute revised;
end $$;
