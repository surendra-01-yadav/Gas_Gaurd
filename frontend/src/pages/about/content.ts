/**
 * Verified facts for the About page. Every entry was checked against the code, the model registry or the project
 * documents on 2026-12-05; the `source` fields say where. Model metrics are NOT stored here: the page reads them
 * live from /api/ml/supervised and /api/ml/status so they always match the registry.
 */

export interface Stage {
  id: string
  title: string
  simple: string
  technical: string
  tech: string
  input: string
  output: string
  source: string
}

export const WORKFLOW: Stage[] = [
  {
    id: 'input', title: 'User input',
    simple: 'You choose what to investigate: a state, a gas-distribution area (GA), a place name, coordinates or a rectangle drawn on the globe.',
    technical: 'The React workstation builds a location object (kind = state | ga | point | bbox | polygon). Place names are resolved with OpenStreetMap Nominatim through the backend.',
    tech: 'React · TypeScript · CesiumJS globe',
    input: 'Your selection or search text', output: 'A location request, e.g. {"kind": "state", "state": "Gujarat"}',
    source: 'frontend/src/pages/LivePage.tsx · GET /api/live/geocode',
  },
  {
    id: 'aoi', title: 'Area selection',
    simple: 'The selection becomes an exact area on the map (the "area of interest").',
    technical: 'The backend turns the request into a GeoJSON polygon using the same state boundaries the map draws. A point becomes a circle of the chosen radius (1–300 km); a drawn rectangle or polygon is used as drawn.',
    tech: 'FastAPI · Shapely',
    input: 'Location request', output: 'AOI polygon (GeoJSON) and its label',
    source: 'backend/app/live_pipeline.py',
  },
  {
    id: 'acquire', title: 'Satellite data acquisition',
    simple: 'GasGuard downloads the newest available methane observations for that area at the moment you ask.',
    technical: 'Sentinel-5P TROPOMI OFFL L3 CH₄ is queried through Google Earth Engine. Responses are cached with their original retrieval time; a failed provider is shown as LIVE DATA UNAVAILABLE and historical data are never substituted.',
    tech: 'Google Earth Engine API · Sentinel-5P',
    input: 'AOI polygon', output: 'Raw XCH₄ values with overpass times, uncertainty and aerosol fields',
    source: 'backend/app/live_providers.py · live_provider_request / live_provider_cache tables',
  },
  {
    id: 'prep', title: 'Data preprocessing',
    simple: 'Noisy single passes are combined into a stable 30-day picture on a fixed grid.',
    technical: '30-day median composite on the 0.25° (~27.75 km) training grid; values outside the physical range 1500–2500 ppb are dropped; prior windows are fetched for temporal features; the India-wide median of the same window is computed as background.',
    tech: 'NumPy · pandas · Earth Engine reducers',
    input: 'Raw observations', output: 'One cleaned value per grid cell per window',
    source: 'backend/app/live_pipeline.py · backend/app/ml_satellite.py',
  },
  {
    id: 'features', title: 'Feature extraction',
    simple: 'For every grid cell, GasGuard measures how unusual the methane is compared with its neighbours, the rest of India and its own recent past, plus the weather.',
    technical: '15 features: methane level, retrieval quality, spatial and local deviations, temporal change, and ERA5-Land wind, temperature and rainfall. The same feature code is used for training and live inference.',
    tech: 'SciPy cKDTree · pandas · ERA5-Land via Earth Engine',
    input: 'Gridded values + weather', output: 'A 15-number feature vector per cell',
    source: 'backend/app/ml_supervised.py (neighbour_features, finish_features)',
  },
  {
    id: 'ml', title: 'Machine-learning analysis',
    simple: 'A trained model gives every cell a score; a second, unsupervised model checks how statistically unusual it is.',
    technical: 'The active XGBoost classifier (loaded from disk, never refitted at request time) produces a Platt-calibrated plume score. The Isolation Forest adds a supplementary anomaly score and percentile.',
    tech: 'XGBoost · scikit-learn · joblib',
    input: 'Feature vectors', output: 'Model plume score, anomaly score and percentile per cell',
    source: 'backend/app/ml_supervised.py (predict_frame) · model_registry table',
  },
  {
    id: 'classify', title: 'Anomaly classification',
    simple: 'Cells whose score reaches the decision threshold become findings. Exact TreeSHAP explains each score.',
    technical: 'A cell is flagged when its plume score is at or above the stored threshold (max-F1 on validation). Without a supervised model, the fallback rule is: ≤ 5th anomaly-score percentile and above the India-wide median.',
    tech: 'XGBoost TreeSHAP (pred_contribs)',
    input: 'Scores', output: 'Findings with class, severity band and feature contributions',
    source: 'backend/app/live_pipeline.py',
  },
  {
    id: 'verify', title: 'Evidence verification',
    simple: 'Each finding is checked against independent observations, such as aircraft and satellite plume catalogues, and against weather and fires.',
    technical: 'The verification engine (rules verify-v6) and evidence fusion (fusion-v1) search Carbon Mapper and NASA EMIT within 20 km and ±30 days, collapse duplicate records of one acquisition, and add FIRMS fires, power plants and meteorology as context.',
    tech: 'Python rules engine · SQLite',
    input: 'Findings', output: 'Verification class and evidence classification with reasons',
    source: 'backend/app/verification.py · backend/app/intelligence.py',
  },
  {
    id: 'results', title: 'Investigation results',
    simple: 'Everything is stored as one investigation with its timestamps, so it can be reopened and compared later.',
    technical: 'Stored in live_investigation (with the full result JSON), live_observation (every scored cell) and live_investigation_evidence. Repeated findings in one cell are grouped into methane events.',
    tech: 'SQLite (WAL mode)',
    input: 'Findings + evidence', output: 'A persisted investigation record',
    source: 'backend/app/live_pipeline.py · backend/app/intelligence.py',
  },
  {
    id: 'visual', title: '3D visualisation and reports',
    simple: 'Results appear on a 3D Earth and can be exported as a PDF report.',
    technical: 'CesiumJS draws the real 0.25° cell footprints on terrain. Plumes and vertical columns are labelled ILLUSTRATIVE. ReportLab writes the PDF on the server with model metadata and caveats.',
    tech: 'CesiumJS · Resium · Leaflet · ReportLab',
    input: 'Stored investigation', output: 'Interactive globe, maps, charts and a PDF',
    source: 'frontend/src/components/LiveEarth.tsx · backend/app/live_report.py',
  },
]

export interface FeatureDoc { name: string; label: string; meaning: string; why: string; unit: string }

/** The 15 features of the active classifier s5p_ch4_plume_xgb v2.0.1 (artifact "features" list). */
export const FEATURES: FeatureDoc[] = [
  { name: 'xch4_ppb', label: 'Methane column', meaning: 'Median methane mixing ratio of the air column over the cell in the window', why: 'The basic measurement being judged', unit: 'ppb' },
  { name: 'uncertainty_ppb', label: 'Retrieval uncertainty', meaning: 'How uncertain the satellite retrieval is', why: 'Lets the model trust noisy cells less', unit: 'ppb' },
  { name: 'aod', label: 'Aerosol optical depth', meaning: 'Haze and dust in the light path', why: 'Aerosols can distort methane retrievals', unit: 'unitless' },
  { name: 'quality_limited', label: 'Quality flag', meaning: '1 if uncertainty > 20 ppb or AOD > 0.3', why: 'Marks observations that need caution', unit: '0 / 1' },
  { name: 'spatial_deviation_ppb', label: 'Above India-wide median', meaning: 'Cell value minus the median of all Indian cells in the same window', why: 'Removes the global methane trend and season', unit: 'ppb' },
  { name: 'local_enhancement_ppb', label: 'Above neighbours', meaning: 'Cell value minus the mean of neighbouring cells (within 0.4°)', why: 'A local source raises one cell more than its surroundings', unit: 'ppb' },
  { name: 'neighbour_std_ppb', label: 'Neighbour variability', meaning: 'Spread of the neighbouring cells', why: 'Shows whether the area is patchy or uniform', unit: 'ppb' },
  { name: 'neighbour_count', label: 'Neighbour coverage', meaning: 'How many of the 8 neighbours have valid data', why: 'Local statistics are weaker with few neighbours', unit: 'count (0–8)' },
  { name: 'temporal_z', label: 'Change vs prior windows (z)', meaning: '(value − mean of previous 3 windows) ÷ their standard deviation', why: 'Detects a sudden rise relative to the cell’s own history', unit: 'unitless' },
  { name: 'temporal_delta_ppb', label: 'Change vs prior windows', meaning: 'Value minus the mean of the previous 3 windows', why: 'The same change in ppb', unit: 'ppb' },
  { name: 'wind_speed_ms', label: 'Wind speed', meaning: 'ERA5-Land 10 m wind speed of the window-mean wind vector', why: 'Strong wind disperses methane quickly', unit: 'm/s' },
  { name: 'wind_u_ms', label: 'East–west wind', meaning: 'ERA5-Land 10 m eastward wind component', why: 'Direction of transport', unit: 'm/s' },
  { name: 'wind_v_ms', label: 'North–south wind', meaning: 'ERA5-Land 10 m northward wind component', why: 'Direction of transport', unit: 'm/s' },
  { name: 'temperature_2m_k', label: 'Temperature', meaning: 'ERA5-Land 2 m air temperature, window mean', why: 'Weather context for the observation', unit: 'K' },
  { name: 'precipitation_m', label: 'Rainfall', meaning: 'ERA5-Land daily total precipitation, window mean', why: 'Cloud and rain reduce valid observations', unit: 'm/day' },
]

/** Isolation Forest s5p_ch4_iforest v1.0.0 features (registry feature_json). */
export const IFOREST_FEATURES = ['xch4_ppb', 'uncertainty_ppb', 'aod', 'aerosol_height_m', 'spatial_deviation_ppb', 'temporal_z', 'quality_limited', 'aerosol_missing', 'month_sin', 'month_cos']

export const EXCLUDED_FEATURES = [
  { name: 'Latitude / longitude, month, date', why: 'Would let the model learn where and when aircraft were sent, not methane physics. A lat/lon-only diagnostic model scores ROC-AUC 0.92 on the test labels, which shows how strong this location bias is.' },
  { name: 'aerosol_height_m', why: 'Almost constant in the product (median 3000.2 m, std 4.2 m); an earlier version split on noise in it.' },
  { name: 'surface_pressure_pa', why: 'Acts as a terrain-height proxy, i.e. a hidden location feature.' },
]

export interface DataSource {
  name: string
  provider: string
  purpose: string
  type: string
  resolution: string
  coverage: string
  role: string
  limits: string
  independent: 'primary' | 'yes' | 'no' | 'context' | 'modelled'
  url: string
}

export const DATA_SOURCES: DataSource[] = [
  {
    name: 'Sentinel-5P TROPOMI CH₄', provider: 'ESA / Copernicus (via Google Earth Engine)', purpose: 'The primary methane measurement',
    type: 'Satellite column-average mixing ratio (XCH₄), OFFL L3', resolution: 'Pixels ~5.5 × 7 km; analysed on a 0.25° (~27.75 km) grid',
    coverage: 'Archive 2024-01 → 2025-12 (72,405 cell-months); live: newest overpasses, 2–6 day latency', role: 'Training features, baselines and every live investigation',
    limits: 'Column average, not surface air or an emission rate; clouds and aerosols remove data; no near-real-time CH₄ product.', independent: 'primary',
    url: 'https://developers.google.com/earth-engine/datasets/catalog/COPERNICUS_S5P_OFFL_L3_CH4',
  },
  {
    name: 'NASA EMIT', provider: 'NASA JPL / LP DAAC (CMR)', purpose: 'Plume labels, observed negatives and independent evidence',
    type: 'Imaging spectrometer on the ISS: CH4ENH enhancement scenes and CH4PLM plume complexes (v002)', resolution: '~60 m pixels',
    coverage: '2024–2025 coverage (10,452 scenes) and 16 Indian plume complexes stored', role: 'Positive labels (plumes) and negative labels (scenes with no plume)',
    limits: 'Opportunistic ISS orbit; detects point sources above its detection limit, not diffuse enhancements.', independent: 'yes',
    url: 'https://earth.jpl.nasa.gov/emit/',
  },
  {
    name: 'Carbon Mapper', provider: 'Carbon Mapper (public catalogue API)', purpose: 'Plume labels and independent verification',
    type: 'Methane plume detections from Tanager, AVIRIS-3 and republished EMIT', resolution: '~30–60 m imagery',
    coverage: '1,207 Indian plume records, 2024-01 → 2026-10', role: 'Positive labels (2024–25) and coincident evidence for live findings',
    limits: 'Publishes detections only (no coverage), and acquisitions are targeted, so sites are geographically clustered.', independent: 'yes',
    url: 'https://data.carbonmapper.org/',
  },
  {
    name: 'ERA5-Land', provider: 'ECMWF / Copernicus (via Google Earth Engine)', purpose: 'Weather features for the classifier',
    type: 'Reanalysis: a weather model constrained by observations, daily aggregates', resolution: '~9 km (0.1°)',
    coverage: 'Matched to every training cell-month and live window', role: 'Wind, temperature and rainfall features',
    limits: 'Modelled near-surface values; not the wind at the plume’s height and not a measurement.', independent: 'modelled',
    url: 'https://developers.google.com/earth-engine/datasets/catalog/ECMWF_ERA5_LAND_DAILY_AGGR',
  },
  {
    name: 'SRON weekly plumes · CAMS hotspots', provider: 'SRON / Copernicus Atmosphere Monitoring Service', purpose: 'Reference benchmark',
    type: 'TROPOMI-derived plume and hotspot catalogues', resolution: 'TROPOMI scale', coverage: '1,084 Indian detections stored',
    role: 'Benchmarking and context', limits: 'Derived from the same satellite, so never counted as independent evidence.', independent: 'no',
    url: 'https://earth.sron.nl/methane-emissions/',
  },
  {
    name: 'Open-Meteo · METAR', provider: 'Open-Meteo (NWP) · aviationweather.gov', purpose: 'Wind at the overpass hour',
    type: 'Modelled and station-measured wind', resolution: 'Point values', coverage: 'Per live investigation',
    role: 'Context for plume drift and the 3D view', limits: 'Context only; never evidence for or against an emission.', independent: 'context',
    url: 'https://open-meteo.com/',
  },
  {
    name: 'FIRMS fires · WRI power plants · Landsat', provider: 'NASA · WRI · USGS (via Earth Engine)', purpose: 'Contextual evidence',
    type: 'Active-fire pixels, plant inventory, land-surface temperature', resolution: '30 m – 1 km', coverage: 'Queried per finding',
    role: 'Explains other possible causes near a finding', limits: 'Context, not methane measurements.', independent: 'context',
    url: 'https://firms.modaps.eosdis.nasa.gov/',
  },
  {
    name: 'GeoNames', provider: 'GeoNames (CC BY 4.0)', purpose: 'Place names',
    type: 'Populated places ≥ 1,000 people + district names', resolution: 'Town centre points', coverage: '7,241 Indian towns, 757 districts',
    role: 'Nearest town to each cell and event; search', limits: 'Names an area; never a source location.', independent: 'context',
    url: 'https://www.geonames.org/',
  },
]

export interface StackItem { name: string; group: string; what: string; why: string; where: string }

/** Verified against frontend/package.json, backend/requirements.txt, deploy/ and the source imports. */
export const STACK: StackItem[] = [
  { group: 'Frontend', name: 'React 18 + TypeScript 5', what: 'Component UI library with static typing', why: 'Large interactive workspace with shared state', where: 'frontend/src/pages' },
  { group: 'Frontend', name: 'Vite 5', what: 'Dev server and production bundler', why: 'Fast reloads; code-split pages', where: 'frontend/vite.config.*' },
  { group: 'Frontend', name: 'Tailwind CSS 3', what: 'Utility-first CSS', why: 'One consistent design system across pages', where: 'frontend/tailwind.config.*, index.css' },
  { group: 'Frontend', name: 'CesiumJS + Resium', what: '3D globe engine and its React bindings', why: 'Terrain-aware 3D Earth with real cell footprints', where: 'CesiumGlobe.tsx, LiveEarth.tsx' },
  { group: 'Frontend', name: 'Leaflet + react-leaflet', what: '2D web maps', why: 'Lightweight maps for events, GIS and investigations', where: 'EventsPage, GisExplorerPage, InvestigationMap' },
  { group: 'Frontend', name: 'Recharts · Framer Motion · Three.js · lucide', what: 'Charts, animation, WebGL helpers, icons', why: 'Analytics charts and the 3D anomaly view', where: 'analytics pages, AnomalyVolume' },
  { group: 'Backend', name: 'Python 3.13 + FastAPI', what: 'Web framework for typed REST APIs', why: 'Fast to build, automatic validation', where: 'backend/app/main.py + routers' },
  { group: 'Backend', name: 'Uvicorn', what: 'ASGI web server', why: 'Runs the FastAPI app (port 8001)', where: 'start-gasguard.ps1, Dockerfile' },
  { group: 'Machine learning', name: 'XGBoost', what: 'Gradient-boosted decision trees', why: 'Primary plume classifier and exact TreeSHAP', where: 'ml_supervised.py, intelligence.py' },
  { group: 'Machine learning', name: 'scikit-learn', what: 'ML toolkit', why: 'Isolation Forest, Platt calibration, StratifiedGroupKFold, metrics, comparison models', where: 'ml_satellite.py, ml_supervised.py, ml_methane_v3.py' },
  { group: 'Machine learning', name: 'NumPy · pandas · SciPy · joblib', what: 'Numerics, tables, spatial trees, model files', why: 'Feature engineering and model storage', where: 'all ML modules' },
  { group: 'Geospatial', name: 'Google Earth Engine API', what: 'Planetary-scale satellite data service', why: 'Sentinel-5P, ERA5-Land, FIRMS, Landsat without downloading archives', where: 'live_providers.py, ingestion.py' },
  { group: 'Geospatial', name: 'Shapely · xarray · netCDF4 · cdsapi', what: 'Geometry and gridded-data libraries', why: 'AOI geometry, CAMS NetCDF files', where: 'investigations.py, ingestion.py' },
  { group: 'Database', name: 'SQLite (WAL)', what: 'Embedded SQL database in one file', why: 'Zero-setup storage; WAL allows reads during writes', where: 'backend/data/gasguard.db' },
  { group: 'Reports', name: 'ReportLab · PyMuPDF', what: 'PDF generation and PDF parsing', why: 'Investigation reports; PNGRB document extraction', where: 'live_report.py, investigations.py, ingestion' },
  { group: 'Testing & deployment', name: 'pytest · Chrome DevTools QA scripts', what: 'Backend tests; headless-browser checks', why: 'API, data-integrity and UI regression checks', where: 'backend/tests, qa-*.mjs' },
  { group: 'Testing & deployment', name: 'Docker · Render', what: 'Container image and hosting', why: 'Public demo deployment', where: 'deploy/render/Dockerfile, render.yaml' },
]

export interface ArchNode { id: string; title: string; lines: string[]; body: string }

export const ARCHITECTURE: ArchNode[] = [
  { id: 'user', title: 'User', lines: ['Browser'], body: 'Chooses an area, runs an investigation, reads results, downloads reports. Nothing runs on the user’s machine except the web page.' },
  { id: 'fe', title: 'React + TypeScript frontend', lines: ['Vite · Tailwind', 'CesiumJS · Leaflet'], body: 'Renders the globe, maps, charts and panels. It calls the backend with fetch() on relative /api URLs (proxied by Vite in development) and never holds API keys or credentials.' },
  { id: 'api', title: 'FastAPI backend', lines: ['REST · JSON', 'Uvicorn :8001'], body: '117 REST endpoints grouped by area: /api/live, /api/ml, /api/intelligence, /api/workspace, /api/verification, /api/pollutants and more. Input is validated; errors return JSON with a message.' },
  { id: 'svc', title: 'Investigation & data services', lines: ['live pipeline · verification', 'events · reports'], body: 'Python modules that run a live investigation step by step (acquire → validate → preprocess → score → correlate → store), verify findings, build methane events and write reports. Long runs execute as background jobs whose state is stored.' },
  { id: 'ml', title: 'Machine-learning engine', lines: ['XGBoost (primary)', 'Isolation Forest (supplementary)'], body: 'Loads the registered model files once and caches them. Inference only: models are never retrained during a request. Retraining is an explicit, versioned action with a promotion gate.' },
  { id: 'sat', title: 'Satellite & reference sources', lines: ['Earth Engine · CMR', 'Carbon Mapper · Open-Meteo'], body: 'External providers queried at request time. Every response is logged with provider, request time and status; cached responses keep their original retrieval time.' },
  { id: 'db', title: 'SQLite database', lines: ['53 tables · WAL', 'live + historical kept apart'], body: 'Stores investigations, scored cells, evidence, the model registry, provider logs, reference catalogues and air-quality archives (2.59 M rows). Live code never writes to the historical training tables.' },
  { id: 'out', title: 'Results & visualisation', lines: ['Cesium 3D · Leaflet 2D', 'PDF reports'], body: 'The frontend reads stored results back through the API. PDFs are generated on the server by ReportLab and stored per investigation.' },
]

export const LIMITATIONS = [
  { title: 'Coarse and indirect measurement', text: 'Sentinel-5P measures the whole air column averaged over a ~28 km cell and 30 days. It cannot see a single pipe or facility.' },
  { title: 'An anomaly is not a source', text: 'Wetlands, rice paddies, landfills, livestock, coal mines and oil & gas all raise methane. An unusual reading does not say which one.' },
  { title: 'Model scores are uncertain', text: 'The classifier has weak skill (test ROC-AUC 0.63; 0.55 in unseen regions). Its score is a ranking, not a probability.' },
  { title: 'Independent evidence is often missing', text: 'Aircraft and high-resolution satellites image only selected places on selected days. No match usually means "not observed", not "no emission".' },
  { title: 'Coverage is not continuous', text: 'Clouds, aerosols, snow and water remove observations. Some cells have no valid data in a window.' },
  { title: 'Weather matters', text: 'Wind spreads methane and rain removes observations. Weather data are modelled near-surface values, not winds at plume height.' },
  { title: 'Training data shape the model', text: 'Labels come from targeted acquisitions, mostly in Gujarat oil & gas areas and city landfills. Performance elsewhere is unproven.' },
  { title: 'Unobserved ≠ methane-free', text: 'Places no instrument looked at are excluded from training and never treated as clean.' },
]

export const DISCLAIMER =
  'GasGuard AI is a satellite-based atmospheric methane investigation and screening platform. It identifies unusual methane observation patterns and organizes supporting evidence. It does not independently confirm pipeline leaks, identify emission sources or replace field measurements.'

export interface Milestone { date: string; title: string; text: string }

/** From PROJECT_EXECUTION_LOG.md, PROJECT_COMPLETION_MATRIX.md, the model registry and git history. */
export const HISTORY: Milestone[] = [
  { date: '2026-11-10', title: 'Sentinel-5P archive and unsupervised model', text: 'Methane archive 2024–2025 ingested; Isolation Forest v1.0.0 trained on 2024 and scored on 2025.' },
  { date: '2026-11-12 → 16', title: 'Labels, supervised models, seven pollutants', text: 'Carbon Mapper and EMIT labels; XGBoost and random forest v2.0.x; v2.0.1 activated; NO₂, SO₂, CO, HCHO, O₃ and aerosol pipelines with seasonal baselines; verification engine; PDF reports.' },
  { date: '2026-11-17', title: 'ML lifecycle', text: 'Model governance and gated promotion; leakage-safe v3 study of five algorithms (candidate not promoted); ground-truth connectors; drift monitoring.' },
  { date: '2026-11-18', title: 'Surface monitors', text: 'OpenAQ and CPCB connected as context for non-methane gases.' },
  { date: '2026-11-27', title: 'Independent re-evaluation', text: 'Test metrics reproduced; region-blocked validation confirmed weak skill in unseen regions.' },
  { date: '2026-12-01 → 04', title: 'Repository and deployment', text: 'Code, data and documentation published; Docker image and Render deployment.' },
  { date: '2026-12-05', title: 'Phase 1 intelligence', text: 'Explainable-AI panel (exact TreeSHAP), multi-satellite evidence fusion and methane event tracking.' },
]

export const ROADMAP: { status: 'COMPLETED' | 'IN DEVELOPMENT' | 'PLANNED'; items: string[] }[] = [
  { status: 'COMPLETED', items: [
    'Live Sentinel-5P investigation with freshness labels', 'Seven pollutant pipelines (2019–2026 archives)', 'XGBoost classifier + Isolation Forest with model registry and rollback',
    'Verification engine and evidence fusion', 'Explainable AI (exact TreeSHAP)', 'Methane event tracking', '3D globe, 2D maps and PDF reports', 'Public deployment (Render)',
  ] },
  { status: 'IN DEVELOPMENT', items: [
    'Better methane labels: 2026 features matched to Carbon Mapper plumes, then re-evaluation', 'Validation of the SO₂, CO, HCHO and O₃ detectors (currently inconclusive)',
  ] },
  { status: 'PLANNED', items: [
    'Atmospheric layers: animated ERA5-Land wind and temperature', 'Temporal analytics workspace (calendar heatmaps, year-over-year)', 'Evidence Laboratory with side-by-side satellite comparison',
    'AI research assistant answering from stored records', 'Expanded scientific PDF report sections', 'District boundary polygons (geoBoundaries ADM2)', 'Authentication before wider public use',
  ] },
]

export const NAV = [
  { id: 'overview', label: 'Overview' },
  { id: 'how', label: 'How it works' },
  { id: 'models', label: 'AI models' },
  { id: 'training', label: 'Training & validation' },
  { id: 'performance', label: 'Model performance' },
  { id: 'data', label: 'Satellite data' },
  { id: 'fusion', label: 'Evidence fusion' },
  { id: 'stack', label: 'Technology stack' },
  { id: 'architecture', label: 'System architecture' },
  { id: 'limits', label: 'Scientific limitations' },
  { id: 'roadmap', label: 'Development roadmap' },
]
