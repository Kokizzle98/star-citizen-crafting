# Vector Desktop Edge Functions (ASSET_FREIGABE v1)

Supabase Edge Functions that let approved users of the web platform link Vector Desktop and
fetch short-lived download links for the 3D model packages of the private asset repository.
The model files never pass through Supabase; the functions only return a GitHub download URL
that is valid for a few minutes.

| Function | Auth | Purpose |
|---|---|---|
| `desktop-link-create` | user JWT (called server-side by `/desktop-login`) | one-time link code, 120 s |
| `desktop-link-redeem` | none (the code is the proof) | exchanges the code for a device token |
| `desktop-status` | device token | approval state |
| `asset-manifest` | device token | `assets.json` of the latest asset release |
| `asset-link` | device token | short-lived download URL for one release asset |
| `desktop-logout` | device token | revokes the device |

Error bodies: `{"fehler": "<code>", "text": "<German display text>"}`, codes
`401 token_ungueltig`, `401 nicht_angemeldet`, `403 nicht_freigegeben`, `403 gesperrt`,
`410 code_abgelaufen`, `429 limit` (with `retry_after_s`), `502 github`, `404 asset_unbekannt`,
`400 eingabe_ungueltig`.

## Security

- Device tokens, codes, states and client addresses are hashed (SHA-256) before they reach the
  database (`database/migrations/desktop/001_desktop_asset_access.sql`).
- Approval, block state, limits and the access log are enforced in SECURITY DEFINER database
  functions; the `*_server` functions are executable by `service_role` only.
- `GITHUB_ASSETS_TOKEN` (fine-grained, only the asset repository, Contents read-only) exists only
  as a Supabase Edge Function secret. It is never returned, logged or committed.
- The asset repository is configured only as the secret `GITHUB_ASSETS_REPO` (`owner/name`);
  the public source has no fallback. Missing or invalid configuration answers `502 github`.
- No CORS headers: the functions are called by Vector Desktop and server-side by the web app.

## Accepted residual risks (owner requirement: files come directly from GitHub)

- `asset-link` returns a GitHub signed URL. GitHub does not offer revocation of a single signed
  URL; it stays usable until it expires (typically a few minutes, set by GitHub). Blocking a user
  or revoking a device stops every new call immediately, not a URL that was already issued.
- The daily byte limit counts issued links with the size reported by GitHub, not transferred
  bytes. Within the URL lifetime the same URL can be fetched again or passed on.
- Both are bounded by the URL lifetime and the per-device / per-user link limits. A strict
  byte meter or instant revocation would need a gateway in the download path (for example a
  separate metering proxy); that is a separate owner decision.

## Deploy

All six functions are deployed with JWT verification at the gateway turned off
(`--no-verify-jwt`), because device tokens are not JWTs; every function authenticates itself.

```
supabase functions deploy desktop-link-create desktop-link-redeem desktop-status \
  asset-manifest asset-link desktop-logout --no-verify-jwt --project-ref <ref>
supabase secrets set GITHUB_ASSETS_TOKEN=<token> GITHUB_ASSETS_REPO=<owner/name> --project-ref <ref>
```

Production deploys and Production secrets need a named owner GO
(`docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`).
