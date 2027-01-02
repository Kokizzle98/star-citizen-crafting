# Catalog reference: local read path for the desktop

Invented data only. Nothing here asks a real address, needs a sign-in or changes a hosted system.
Contract: `docs/proposed/CATALOG_REFERENCE_V3.md`.

`samples.mjs` writes sources, references, `steps.json` (29 steps, one profile, in this order) and `sequences.json`
(short runs, each with an empty profile). `serve.mjs` answers them on this machine.

## Windows (PowerShell, in the root of the repository)

Needs Node 24, Git and Python 3.12 or newer. `<samples>` is a new folder outside the repository.

```powershell
$env:VECTOR_PYTHON = (Get-Command python).Source   # or the full path of the python.exe to use
node tests\integration\catalog-reference\samples.mjs <samples> --tool scripts\scmdb-publish\generators\catalog-local-v1
node tests\integration\catalog-reference\serve.mjs 8787 <samples>
```

On Linux and macOS the same with `/` and without `VECTOR_PYTHON`. Whoever gets finished samples needs only Node:
`node serve.mjs 8787 samples` in the unpacked folder. Ctrl+C ends the server.

Settings of the desktop, in a fresh user folder. They replace the fixed addresses of section 1 of the contract for this check only:

| Setting | Value |
|---|---|
| Address | `http://127.0.0.1:8787/api/catalog/v1` |
| Environment | `DEVELOP` |
| Base of the sources | `http://127.0.0.1:8787` (serves `/raw/...` and `/api/repos/...`) |

## Per step

1. `GET /step/<name>`, for a sequence `GET /step/<sequence>/<name>`. Begin every sequence with an empty user folder.
2. Let the client check once.
3. Compare the result, and always what is active now with `active`.

| `expected` | Meaning |
|---|---|
| `TAKEN` | The reference is stored. With the same content and a higher number a client may say "unchanged" |
| `UNCHANGED` | Nothing to do |
| `KEPT` | Refused or failed; the state is the one from before |

| `loads` | Requests to `/raw` and `/api/repos`, see `GET /requests` |
|---|---|
| `all` | Thirteen: eleven files and two commits |
| `none` | None |
| `changed` | Only what this client does not have yet |
| `missing` | None, or what it has dropped since |
| not given | Depends on the order of parallel loads; do not count |
