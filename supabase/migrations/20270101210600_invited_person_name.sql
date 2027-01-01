-- #2695: accepting an invitation saved the person's name as `name`, but every
-- label reads `full_name`, so the brewery only ever saw their email. The app now
-- saves `full_name`; this copies the names people have already typed.
update auth.users
   set raw_user_meta_data = raw_user_meta_data || jsonb_build_object('full_name', btrim(raw_user_meta_data->>'name'))
 where nullif(btrim(raw_user_meta_data->>'name'), '') is not null
   and nullif(btrim(raw_user_meta_data->>'full_name'), '') is null;
