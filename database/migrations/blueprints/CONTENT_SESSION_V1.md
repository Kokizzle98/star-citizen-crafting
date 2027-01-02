# Content session v1

Contract of `010_content_session_v1.sql`. Status: repository migration, **not applied to any hosted database**. It
implements a PROPOSED draft (CONTENT-02) and does not freeze it. It answers one question of the content worker: does this
access token belong to a running session of VECTOR Desktop?

## Request

`POST /rest/v1/rpc/check_content_session_v1` at the fixed VECTOR project of the environment, with

- `apikey`: the publishable key. Never a secret or service key.
- `Authorization: Bearer <access token>`: the token the desktop sent, unchanged. Never a refresh token.
- `Content-Type: application/json` and the body `{}`. Any field in it, such as a user or session ID, ends in 404.

Without a token, or with one that is not `Bearer <value>`, the worker answers 401 by itself and does not ask.

## Answers

**Deliver only for status 200 with the JSON value `true`.** The function never answers `false`.

| Answer of Supabase | Meaning | Worker to the desktop |
| --- | --- | --- |
| 200, body `true` | running desktop session | deliver |
| 403, `code` `42501` **and** `message` `AUTH_REQUIRED` | no desktop session: web, another client, ended, too old, inactive, banned, deleted | 401 |
| 401, `code` `PGRST301`, `PGRST302`, `PGRST303` or `42501` | token expired, invalid, of another environment, or without a user | 401 |
| 404, `PGRST202` | migration 010 is missing, or the body was not `{}` | 503 |
| 403 with another `message`, for example `permission denied for function …` | right missing: a fault of the setup | 503 |
| 401 without one of these codes, for example a wrong publishable key | fault of the setup | 503 |
| everything else: 429, 5xx, redirect, no JSON, time limit, no connection | cannot be checked | 503 |

The reason for an `AUTH_REQUIRED` is deliberately not told, so the worker cannot separate a web session from an ended one.
Both are 401. The worker has no case for 403 here, because there is no right beyond the session. The same table as code:
`workerStatus` in `tests/content-session-scenarios.mjs`.

## Rules for the worker

- Ask before every protected list, file and range request. Never keep a positive answer for a later request.
- Do not follow redirects, set a time limit, and do not pass on the answer of Supabase. No token in logs, addresses or errors.
- Public content is delivered without asking, also while the check is down.
- Address and publishable key are fixed settings of the environment, never values from the request. A token of DEVELOP is
  invalid on Production and the other way round.

## What is checked

`private.blueprint_desktop_actor()` of 002, unchanged; see `BLUEPRINT_SYNC_V1.md`, section "Sessions": the session exists,
belongs to the user of the token, has not passed `not_after`, is at most 90 days old, was renewed within 30 days, the
account is not banned, and the session belongs to the client in `private.blueprint_desktop_client`. While that table is
empty, everyone is refused. Not needed: a player, the RSI check, a crew, a device link, the switch of the takeover.

It only reads, does not prolong the session and answers nothing about the person. The end of a session counts at the next
request; a transfer that already runs is not cut off.
