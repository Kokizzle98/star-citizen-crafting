DO $package$
BEGIN
  PERFORM set_config(s.key, s.value, true) FROM jsonb_each_text(current_setting('vector.package_saved')::jsonb) s;
END;
$package$;
