# Security audit (2026-11-17)

| Area | Finding | Status |
|---|---|---|
| Server credentials | Earth Engine uses OAuth/service credentials stored outside the repo (`~/.config/earthengine`). There is no `backend/.env`. A scan of source, logs and the built bundle found no private keys, Google API keys or OAuth tokens | Pass |
| Earth Engine identifiers | Tile URLs contain the project ID, so they are proxied through `/api/context/thermal/tiles/{token}`, which uses random tokens that expire after 3 h. No API response contains `projects/` (checked) | Pass |
| Browser token | The Cesium ion access token (`VITE_CESIUM_ION_TOKEN`) is bundled into the frontend by design, like every `VITE_` variable | **Action:** restrict the token to the allowed origins in the Cesium ion dashboard |
| SQL injection | All user values are bound parameters. Dynamic `ORDER BY` / `SET` clauses use whitelists (sort keys, journal columns). Tests send injection strings to pollutant codes and pipeline names | Pass |
| Path traversal | Report PDFs resolve only for investigation IDs that exist in the database. Experiment records are served only from inside `backend/data`. Tile tokens are restricted to `[A-Za-z0-9_-]`. Tested | Pass |
| Input validation | Coordinates are limited to the India domain; numeric query types are enforced (422); watch intervals are 6–720 h; confirmation records need kind, source and reference; length limits apply | Pass |
| CORS | Restricted to `localhost` / `127.0.0.1` on ports 5173 and 4173 | Pass (local deployment) |
| Authentication | None. The API is a local research service bound to `127.0.0.1` | **Risk if exposed:** add authentication before binding to a public interface |
| Write endpoints | Watches, confirmations, ingestion, promotion and rollback are unauthenticated, though protected by validation and gates | Same as above |
| Error messages | Provider errors are truncated to 160–300 characters, with no stack traces in responses | Pass |
| Logging | No secrets are logged; provider requests log status and duration only | Pass |
| Database | WAL mode, a 30 s busy timeout, online backups, additive migrations | Pass |
| Report generation | Built with ReportLab from stored data only; text is escaped through Paragraph markup | Pass |

Automated checks: `test_mlops.py::test_api_input_safety`, `test_verification.py::test_measured_thermal_is_real_or_unavailable` (no server IDs leak), and the report path and ID handling in `test_live_jobs_reports.py`.


## Credentials added 2026-11-18

- `backend/.env` now holds `OPENAQ_API_KEY`, `DATA_GOV_IN_API_KEY` and `NASA_EARTHDATA_TOKEN`. It is git-ignored, the keys are read server-side only, and they are not present in any other project file (scanned).
- **Rotate all three keys.** They were pasted into a chat conversation, so treat them as exposed: regenerate them in each provider's dashboard and update `backend/.env`.
- The Earthdata token also embeds the account username in its payload.
- HTTPS interception was observed once on this machine (a self-signed chain for `oauth2.googleapis.com`). Check antivirus HTTPS scanning, VPN or proxy settings. TLS verification remains enabled.
