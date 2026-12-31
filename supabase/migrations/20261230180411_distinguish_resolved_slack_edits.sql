-- Before #2797, even a due edit kept the previous resolved_at. Compare the
-- completion with the occurrence's last transition (both use database time).
-- Keep the reference on ties: another post could duplicate a still-due message.
update public.notification_deliveries d
   set provider_conversation_id = null, provider_message_id = null
  from public.notification_occurrences o
 where o.id = d.occurrence_id
   and d.provider = 'slack' and d.state = 'updated' and d.resolved_at is not null
   and (d.provider_conversation_id is not null or d.provider_message_id is not null)
   and ((o.state = 'resolved' and d.updated_at > o.updated_at)
     or (o.state = 'active' and d.updated_at < o.updated_at));
