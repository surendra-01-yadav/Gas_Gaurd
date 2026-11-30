# Frontend redesign: light glass, map-first (2026-11-19)

The backend, ML, APIs, data provenance and all routes are unchanged. Every old URL still works.

Source backup taken before the redesign: `qa-backups/redesign-20261119/` (`src/`, `tailwind.config.js`, `index.html`).

## 1. Navigation

| Before | After |
|---|---|
| 8 primary items (Overview, Live Investigation, Globe, Pollutants, Workspace, Dashboard, Investigations, Reports) plus a "More" menu of 6 | 3 primary items: **Explore · Investigations · Reports** |
| Workspace, Dashboard, Compare and Timeline as separate top-level pages | Tabs inside Investigations: *Live workstation · History · Activity · Compare · Timeline* (all functionality kept) |
| Data sources, governance, ML lab, observatory and others in "More" | A contextual **Data & models** popover with grouped entries: Analysis, Data & models, Infrastructure |

New routes:
- `/investigations` opens the live workstation;
- `/investigations/history` opens the investigation archive.

Aliases kept: `/live`, `/workspace`, `/analysis`, `/analysis/:id`, `/dashboard`, `/compare`, `/timeline`, `/explore`, `/overview` and every other existing route. QA scripts and deep links continue to work.

## 2. Design system

| Area | What it uses |
|---|---|
| Tokens (`tailwind.config.js`) | background `paper #F7F9FC`, secondary `mist #EEF2F7`, blue primary (`forest-*` / `brand-*` scale, 600 = `#2459E8`), cyan/teal secondary, ink `#14213A`, muted `#5B6880`, line `#E2E8F1`; shadows `card`, `glass`, `float`; Inter with system fallbacks |
| CSS (`index.css`) | `.glass`, `.glass-strong`, `.glass-subtle`, `.icon-btn`, `.seg` / `.seg-item`, `.page-title`, `.skeleton`; `color-scheme: light`; a global `prefers-reduced-motion` override |
| Components (`src/components/glass.tsx`) | GlassPanel, Button, IconButton, Tooltip, Popover + MenuItem (dropdown), SearchField, StatusDot, StatusPill, Skeleton, Collapsible, SidePanel, Modal, NotificationProvider/useNotify, Segmented, MotionPage, useMotion |
| Icons | Lucide (`lucide-react@0.454.0`, pinned). Emoji and glyph icons in the redesigned surfaces were replaced |
| Motion | Framer Motion (`framer-motion@11.11.17`, pinned): page fade-and-rise (220 ms), popovers (160 ms), panels and modals (180–240 ms), navigation highlight (240 ms). `useReducedMotion` turns these off, and CSS transitions are also disabled under reduced motion |
| Light theme only | No dark mode, black surfaces or neon. The Cesium globes use a pale sky (`#eef3f9`) with the skybox, sun and moon hidden |

## 3. Pages

### Explore (`/`)
- **Map-first.** The globe fills the viewport. All controls float in glass panels: the area-of-interest panel on the left, evidence layers on the right, and the monthly timeline at the bottom.
- **Collapsible panels.** Both side panels collapse (open by default on screens ≥ 1024 px, closed on phones). The centre context chip shows the AOI and month, has toggles for both panels, and holds the Results button once an investigation exists.
- **One Investigate action.** A "Latest data" / "Archive 2024–25" toggle sits above it, replacing the two previous buttons. Results from the archive are still labelled HISTORICAL.
- **Clean first view.** It opens as a rotating, zoomed-out Earth with no anomaly markers until an investigation runs (unchanged behaviour).
- **Removed clutter:**
  - the gas chips (CO₂ and NH₃ were disabled placeholders);
  - duplicated panel headers;
  - the "Investigate = historical" footnote (now explained by the toggle).
- **Globe controls follow the panels.** The map controls move with the panels via CSS variables (see `docs/MAP_ENGINE_EVALUATION.md`).
- **AOI types preserved:** state (+ district and city zoom), geographical area, point-radius, rectangle, polygon, circle. Geodesic measurement is unchanged.

### Investigations
- **Live workstation** (`/investigations`, alias `/live`). The map is full-screen; the workstation panel floats on the left (a bottom sheet on phones) and can be hidden. It has quick links to History. Stage progress, verification, evidence ledger, model rows and watch scheduling are unchanged.
- **History, Activity, Compare, Timeline.** The existing pages, restyled, sharing one tab bar.

### Reports (`/reports`)
- Live and Archive tabs, plus a search filter.
- Compact tables with status pills.
- **In-place PDF preview.** The API serves PDFs as attachments, so the preview fetches the bytes and displays them from a blob URL. The backend is unchanged.
- Download and open-in-new-tab actions.
- Loading skeletons and empty states.

### Other pages
All other pages pick up the new tokens. Specific changes:
- the pollutant sub-navigation is now a segmented control;
- the dark NGPL hero card on the national overview is now a light blue-cyan card;
- remaining dark components were converted with a scripted class mapping and then reviewed: Verification, EvidenceLedger, AnomalyAnalysis, VisualResults, HistoricalGroundView, ErrorBoundary.

## 3b. Phase 2 (same day)

### Understandable analysis: the five questions
The live result is reorganised around five questions:
1. **What was detected?** Status, headline and the plain-language assessment.
2. **Where was it observed?** Area, coverage, resolution, window, and the findings list (select a finding to fly to it).
3. **How strong is the evidence?** The verification class and summary, the model (XGBoost primary, Isolation Forest supplementary, with its test metrics), Carbon Mapper and EMIT coverage, and missing evidence.
4. **Environmental conditions.** Modelled wind, temperature and cloud; measured METAR; CAMS context; what these do to retrievals.
5. **What does it mean?** The meaning, why it was flagged, and the scientific limitation: an anomaly is not a confirmed leak.

How the detail is arranged:
- Data provenance and the report download sit in a collapsed "Data provenance & report" section.
- The selected finding keeps its verification panel, evidence ledger and technical details.
- Its duplicated "Environmental conditions" block was merged into question 4.

### 3D plume display controls
When a methane finding with an illustrative plume is selected, a small "Plume display" panel offers:
- opacity (10–100 %);
- density (0.25–1.5×);
- reset.

These change only particle alpha and emission rate, through `GroundPlumeHandle.setStyle`, without rebuilding the scene. They are labelled "Display settings only — not a measured plume, height or emission rate". Plume, wind, concentration-overlay and 3D-building visibility toggles already existed.

### Street-level context
`ContextPanel` already uses Mapillary when `MAPILLARY_TOKEN` is set in `backend/.env`. Otherwise it shows a clear "unavailable" state, and the fallback is the 3D-buildings/photoreal ground view.

Apple Look Around would need MapKit JS with an Apple Developer token. It is not configured and is not added: a second map SDK would also be required.

### Loading feedback
- **Explore** and **Live** Investigate buttons show a spinner while running.
- **Workflow stages** use real backend stage states. The running stage has a spinner; no percentages are invented. The top progress bar counts completed backend stages.
- **Lazy pages** show a skeleton while their chunk loads.

### Performance: route-level code splitting
Every page except Explore (the landing route) is loaded with `React.lazy`. The `Suspense` boundary sits inside the shell, so navigation never blanks the navigation bar.


## 3c. Phase 3 (same day): analysis, street level, 3D and polish

### Archive investigation analysis (`/analysis/:id`)
The page was rebuilt around seven questions, using only the stored record from `/api/investigations/{id}`:

1. **What was detected?** The headline and a findings table (observed, baseline, Δ, Isolation Forest percentile, band). Rows select a finding. The table values are checked against the API in `qa-analysis`.
2. **Where?** The existing embedded map (`VisualResults`).
3. **What did the model identify?**
   - Registry metadata: training and test periods and row counts, in-sample or out-of-sample, KS drift, test anomaly rate.
   - The features used.
   - The observed score range.
   - A statement that this record holds no supervised-classifier output (XGBoost is applied in live investigations).
4. **What supporting evidence exists?** Carbon Mapper corroboration for the selected finding, and source availability grouped by status.
5. **Environmental and observing conditions.** Uncertainty, aerosol optical depth and layer height, QA flag, temporal z and spatial deviation. It states that wind is not stored for archive months.
6. **Limitations.**
7. **What the result means.** An evidence level computed with stated rules:
   - insufficient evidence;
   - no anomaly flagged;
   - weak or inconclusive (statistical anomaly only);
   - moderate (statistical anomaly plus a nearby independent Carbon Mapper plume).

   It always closes with the line "not a confirmed leak; needs attribution and field verification".

Charts live in `components/ArchiveAnalysis.tsx`. Each is labelled Observed, Model output or Data quality, and empty inputs show an honest empty state:
- **Methane over time:** monthly mean observed vs mean seasonal baseline, with findings overlaid. Straight segments, only months present in the record, no smoothing.
- **Isolation Forest output:** deviation vs percentile for every stored scored observation, with the flag threshold. The caption states these are the most unusual subset of all scored cell-months.
- **Enhancement above baseline per finding:** bars from zero. A truncated-axis observed-vs-baseline chart was rejected as visually misleading.
- **Data quality:** a retrieval-uncertainty histogram parsed from each observation's stored QA string, plus the QA-flag count.

### Street-level context (Mapillary)
- **Backend** (`context.street_imagery`, `GET /api/context/street?lat&lon&radius_km&limit`):
  - The token is used only server-side.
  - Results are filtered to the radius and sorted by geodesic distance, each with a bearing from the finding.
  - Each image carries the public Mapillary page link, attribution (CC BY-SA 4.0) and the caveat.
  - Responses are cached for 30 min.
  - Provider errors are reported as unavailable, not hidden.
  - Tested in `tests/test_street_imagery.py`.
- **Frontend** (`components/StreetView.tsx`):
  - radius selector (0.5–3 km), large image with previous/next, thumbnails (lazy-loaded);
  - capture date, distance and compass direction from the finding, camera heading and coordinates;
  - "Explore on Mapillary" link and attribution;
  - skeleton, retry, 30 s timeout and request cancellation.
- **Where it appears:** the evidence panel (`ContextPanel`), a **Street level** step in the live map's View controls (Whole area → Observed cell → Ground view → Street level), and the archive 3D view.
- **Credential:** `MAPILLARY_TOKEN` is **not configured**, so every entry point shows the honest unavailable state and points to Photoreal or 3D buildings instead. The available state is verified with a test-only intercepted response in `qa-analysis.mjs`.

### 3D
- The archive 3D view (`HistoricalGroundView`) was rebuilt with glass controls: layer toggles, a View ladder including street level, and the same plume display controls as the live view.
- The plume stays anchored at the finding. `qa-analysis` checks that the origin equals the finding's coordinates to 1e-4°.

### Polish fixes found by testing
- **Recharts warning:** a `ref` field in chart data was spread onto bar elements; it was renamed.
- **Reports widened the page on phones:** the visually hidden link label escaped the table's scroll box; the link is now its positioning context.
- **Mobile overflow:** fixed on Overview, Model governance and Pollutants (grid items `min-w-0`, readiness badge wraps). The empty notification region no longer takes layout space.
- **Duplicate submissions:** watch scheduling now has a busy state.

### Performance notes
- The History and Reports lists hold at most 100–200 rows (API limits). Virtualisation was judged unnecessary at that size.
- New chart bars render without animation.
- The plume restyles without rebuilding particle systems.
- Street thumbnails lazy-load, and street requests are cached server-side and cancellable client-side.

## 4. Honesty constraints kept
- No new data, charts or statistics were introduced. Every number shown still comes from the existing APIs.
- The footer and the legends state that scores are rankings, not probabilities, and that anomalies are not confirmed leaks.
- HISTORICAL and LIVE labelling is unchanged.

## 5. Intentional test changes
- `qa-explore.mjs`, `qa-master.mjs` and `qa-flow.mjs` now click **"Archive 2024–25"** before **"Investigate"**, because the archive run is now chosen with the toggle.
- No assertions were removed or weakened.
- `data-testid="explore-live"` remains on the Investigate button whenever "Latest data" is selected.

## 6. Performance
- Framer Motion and Lucide first added +45 KB gzip. Route-level code splitting then cut the main entry chunk from 1,475.6 KB to 124.0 KB gzip; Cesium and the other pages load on demand.
- The Cesium chunk is unchanged in structure.
- Glass blur is limited to small floating panels, not full-screen layers.

## 7. Progress checklist

| Item | Status |
|---|---|
| Inventory existing UI; map-engine evaluation | Done (`docs/MAP_ENGINE_EVALUATION.md`) |
| Design tokens, glass utilities, component kit | Done |
| Three-item shell with contextual menu, mobile sheet and page transitions | Done |
| Explore map-first with floating, collapsible panels | Done |
| Investigations consolidated (workstation + tabs) | Done |
| Reports: compact table, preview, download | Done |
| Secondary pages restyled through tokens | Done (token-level; layouts not rebuilt) |
| Five-question analysis, plume display controls, lazy routes, loading feedback | Done |
| Regression | Done: all suites pass (`docs/TEST_RESULTS.md`, redesign section) |

**Not done yet (candidates for follow-up):**
- **Blocked (credential):** street-level imagery needs `MAPILLARY_TOKEN` in `backend/.env`. The integration is complete and tested with a fixture; the real service is unverified until a token is added.
- Apple Look Around was evaluated and not adopted (see `docs/MAP_ENGINE_EVALUATION.md`).
- Done: model plume scores are shown as 0–1 ranking scores everywhere (UI, PDF, explanation text); `qa-live` was updated deliberately.
- Large lists (History, Reports) are not virtualised: they hold at most 100–200 rows.
- Done: the archive investigation detail page is restructured (section 3c). The `/analysis` list page is a restyled list.
- Dashboard statistics still partly overlap the History page's counts.
