-- The portal and Edit draft can save '' for no note. Compare and describe
-- it as absent when editing the note, without rewriting a note not sent.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.set_order_date_and_po(uuid,date,boolean,text,uuid,uuid,text)'::regprocedure);
  v_old text := $old$v_note := case when p_note is null then o.note else nullif(btrim(p_note), '') end;$old$;
  v_new text := $new$if p_note is null then
    v_note := o.note;
  else
    o.note := nullif(btrim(o.note), '');
    v_note := nullif(btrim(p_note), '');
  end if;$new$;
begin
  if array_length(string_to_array(v_definition, v_old), 1) <> 2 then
    raise exception 'Expected exactly one note assignment in set_order_date_and_po';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;
