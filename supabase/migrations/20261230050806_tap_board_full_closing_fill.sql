-- Preserve every existing interval while allowing nearly full and full kegs to come off tap.
alter table public.tap_intervals
  drop constraint tap_intervals_closing_fill_check,
  add constraint tap_intervals_closing_fill_check check (closing_fill in (0, .25, .5, .75, 1));
