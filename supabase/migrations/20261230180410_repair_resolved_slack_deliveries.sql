-- Before #2797, a successful Resolved edit kept the Slack message reference.
-- Pending edits still need it, and ordinary edits have no resolution date.
update public.notification_deliveries
   set provider_conversation_id = null, provider_message_id = null
 where provider = 'slack' and state = 'updated' and resolved_at is not null
   and (provider_conversation_id is not null or provider_message_id is not null);
