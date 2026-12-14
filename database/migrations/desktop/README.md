# Desktop migrations

- `001_desktop_asset_access.sql`: approval / block state, linked Vector Desktop devices, one-time
  link codes, access log and limits for the contract ASSET_FREIGABE v1. Read and written only
  through SECURITY DEFINER functions; see the header of the file for the security model.

Apply order: after the existing schema (needs `public.profiles`, `public.user_app_roles` and
`public.is_current_user_admin()`). Tested in `tests/desktop-asset-access-migration.test.mjs`.
Applied to `DEVELOP` under `DB-ENV-12`; Production needs a named owner GO and the `DB-ENV-08`
postchecks.
