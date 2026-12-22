-- Definitions and rows are written as text for the comparison. These settings
-- decide how that text looks; the previous values come back right after it.
DO $package$
DECLARE
  v_name text;
  v_saved jsonb := '{}';
BEGIN
  FOREACH v_name IN ARRAY ARRAY['search_path', 'TimeZone', 'DateStyle', 'IntervalStyle', 'extra_float_digits',
    'bytea_output', 'quote_all_identifiers', 'row_security'] LOOP
    v_saved := v_saved || jsonb_build_object(v_name, current_setting(v_name));
  END LOOP;
  PERFORM set_config('vector.package_saved', v_saved::text, true), set_config('search_path', '', true),
    set_config('TimeZone', 'UTC', true), set_config('DateStyle', 'ISO, YMD', true),
    set_config('IntervalStyle', 'postgres', true), set_config('extra_float_digits', '1', true),
    set_config('bytea_output', 'hex', true), set_config('quote_all_identifiers', 'off', true),
    -- A policy that would hide rows must raise an error instead.
    set_config('row_security', 'off', true);
END;
$package$;
