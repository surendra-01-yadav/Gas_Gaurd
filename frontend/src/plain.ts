/**
 * Plain-language wording used across GasGuard (one place, so every screen says the same thing the same way).
 * Technical codes from the backend stay unchanged; only what people read is simplified here.
 */

/** Overall status of an investigation. */
export const STATUS_PLAIN: Record<string, string> = {
  ENHANCEMENT_DETECTED: 'Higher-than-normal gas found',
  ANOMALY_DETECTED: 'Higher-than-normal gas found',
  MODEL_ANOMALY_NO_ENHANCEMENT: 'Flagged by the computer, but gas is not higher than normal',
  NO_ENHANCEMENT_DETECTED: 'Nothing unusual found',
  NO_ANOMALY_DETECTED: 'Nothing unusual found',
  INSUFFICIENT_EVIDENCE: 'Not enough data to tell',
  LIVE_DATA_UNAVAILABLE: 'No new satellite data available',
}

/** What the computer model says about one area. */
export const MODEL_CLASS_PLAIN: Record<string, string> = {
  'METHANE PLUME DETECTED': 'Looks like a plume',
  'NO VERIFIED PLUME DETECTED': 'Does not look like a plume',
  'INSUFFICIENT EVIDENCE': 'Not enough data to tell',
}

/** How old the newest satellite picture is. */
export const FRESHNESS_PLAIN: Record<string, string> = {
  LIVE: 'Fresh data',
  RECENT: 'Recent data',
  DELAYED: 'Slightly old data',
  STALE: 'Old data',
  UNAVAILABLE: 'No data',
}

/** Severity of the computer flag (not of the gas, not of a leak). */
export const SEVERITY_PLAIN: Record<string, string> = {
  critical: 'Very strong flag',
  high: 'Strong flag',
  moderate: 'Medium flag',
  low: 'Weak flag',
}

export const plainStatus = (s?: string | null) => (s ? STATUS_PLAIN[s] ?? s : '—')
export const plainClass = (c?: string | null) => (c ? MODEL_CLASS_PLAIN[c] ?? c : '—')
export const plainFreshness = (f?: string | null) => (f ? FRESHNESS_PLAIN[f] ?? f : '—')

/** ppb -> words people can picture. */
export function ppbWords(v: number | null | undefined) {
  if (v == null || !Number.isFinite(v)) return 'not available'
  return `${v.toFixed(1)} parts per billion`
}

export interface GlossaryEntry {
  term: string
  /** other words that mean the same thing in the app */
  also?: string[]
  plain: string
  example?: string
}

/** Every technical word that still appears in the app, explained in one or two everyday sentences. */
export const GLOSSARY: GlossaryEntry[] = [
  { term: 'Methane (CH₄)', also: ['CH4', 'CH₄'], plain: 'The main gas in natural (cooking and pipeline) gas. It is invisible and has no smell on its own. It also comes from landfills, farms, coal mines and wetlands.' },
  { term: 'Plume', plain: 'A cloud of gas drifting away from one place, like smoke from a chimney but invisible.' },
  { term: 'Leak / release', also: ['emission'], plain: 'Gas escaping into the air. A plume shows gas is escaping; it does not by itself prove a pipe is broken or who is responsible.' },
  { term: 'Sentinel-5P (TROPOMI)', also: ['Sentinel-5P', 'TROPOMI', 'S5P'], plain: 'A European satellite that measures methane over the whole of India every day. It sees in large squares (about 28 km across), so it notices "more gas in this area" but cannot point to a single chimney or pipe.' },
  { term: 'Tanager, NASA EMIT', also: ['EMIT', 'Tanager', 'Carbon Mapper'], plain: 'Satellites that take sharp pictures (30–60 m detail) and can photograph a single methane plume. They only look at some places on some days.' },
  { term: 'ppb (parts per billion)', also: ['ppb'], plain: 'How much methane is in the air: 1,900 ppb means 1,900 methane molecules in every billion air molecules. Normal air over India is about 1,900–1,960 ppb.', example: '+10 ppb means a little more methane than usual.' },
  { term: 'XCH₄ / column methane', also: ['XCH4', 'XCH₄', 'column'], plain: 'The average amount of methane in the whole column of air above a spot, from the ground to the top of the sky. It is what the satellite measures.' },
  { term: 'Cell / grid cell', also: ['footprint', 'analysis cell'], plain: 'One square on the map that the satellite measures as a single value — about 28 × 28 km.' },
  { term: 'Baseline / usual level', also: ['seasonal baseline', 'baseline'], plain: 'How much methane this same square normally has at this time of year. We compare today with it.' },
  { term: 'Deviation', also: ['seasonal deviation'], plain: 'How far today\'s reading is above (+) or below (−) the usual level for this square.', example: '+9 ppb = 9 parts per billion more than usual.' },
  { term: 'Enhancement / higher than normal', also: ['enhancement', 'elevated'], plain: 'The square has clearly more methane than usual — more than the satellite\'s own measuring error.' },
  { term: 'Anomaly', also: ['atmospheric anomaly', 'model anomaly'], plain: 'Something unusual in the data. It might be a real gas release or just a glitch, so it always needs checking.' },
  { term: 'Uncertainty', also: ['measurement uncertainty', 'retrieval uncertainty'], plain: 'How much the satellite\'s measurement could be off by. Differences smaller than this cannot be trusted.' },
  { term: 'Overpass', also: ['latest overpass', 'acquisition'], plain: 'The moment the satellite flew over the area and took its measurement.' },
  { term: '30-day median', also: ['median', 'composite'], plain: 'The middle value of all the satellite readings from the last 30 days. Using the middle value hides one-off bad readings.' },
  { term: 'Fresh / recent / old data', also: ['freshness', 'LIVE', 'STALE', 'DELAYED'], plain: 'How old the newest satellite picture is. Old data cannot show what is happening today.' },
  { term: 'Computer model / AI model', also: ['model', 'classifier', 'XGBoost', 'machine learning'], plain: 'A program that learned from past examples of plumes to point out squares worth checking. It makes many mistakes, so its flags are suggestions, not proof.' },
  { term: 'Model score', also: ['plume score', 'ranking score', 'probability'], plain: 'A number from 0 to 1 the model gives each square. Higher means "more worth checking". It is not the chance that a leak exists.' },
  { term: 'Threshold', plain: 'The cut-off score: squares scoring above it are flagged by the model.' },
  { term: 'Flag / flagged', plain: 'The computer picked this square out as worth a look.' },
  { term: 'False alarm (false positive)', also: ['false positive'], plain: 'The system flagged a place, but no plume was really there.' },
  { term: 'Missed plume (false negative)', also: ['false negative'], plain: 'A plume was really there, but the system did not flag it.' },
  { term: 'Precision', plain: 'Of all the places the system flagged, how many really had a plume.', example: '4% precision = about 4 real plumes in every 100 flags.' },
  { term: 'Recall', plain: 'Of all the real plumes, how many the system found.', example: '43% recall = it found 43 of every 100 plumes.' },
  { term: 'Accuracy', plain: 'Share of all answers (yes and no) that were right. Misleading here: because almost every square has no plume, saying "no" everywhere already gets about 98%.' },
  { term: 'F1 score', plain: 'One number that combines precision and recall (0 = useless, 1 = perfect).' },
  { term: 'ROC-AUC', also: ['AUC'], plain: 'How well the model puts real plumes above empty squares when ranking them: 0.5 = coin toss, 1.0 = perfect.' },
  { term: 'PR-AUC', also: ['average precision'], plain: 'Like ROC-AUC but focused on how clean the top of the list is. Compare it with how rare plumes are (about 0.02 here).' },
  { term: 'Calibration', plain: 'Whether the model\'s scores match reality — e.g. of squares scored 0.10, do about 10% really have a plume?' },
  { term: 'Verification', plain: 'The extra checks GasGuard runs on every flag: data quality, repeat sightings, neighbouring squares, wind, and other satellites.' },
  { term: 'Not enough data to tell', also: ['insufficient evidence', 'insufficient data'], plain: 'Clouds or missing readings mean we cannot judge this place. It does NOT mean there is no gas.' },
  { term: 'Confirmed by a second satellite', also: ['independently corroborated', 'independent evidence'], plain: 'A different, sharper satellite (Tanager or NASA EMIT) also photographed a plume here — the strongest evidence GasGuard can give without a ground visit.' },
  { term: 'Isolation Forest', plain: 'An older computer method that only looks for "odd" readings without knowing what a plume looks like. Kept as a backup.' },
  { term: 'SHAP / main factors', also: ['SHAP', 'TreeSHAP', 'contributions'], plain: 'A breakdown of which measurements pushed the model\'s score up or down for this square.' },
  { term: 'Wind (modelled)', also: ['ERA5', 'modelled'], plain: 'Wind speed and direction from a weather computer model, not measured on the spot. Used to guess which way gas would drift.' },
  { term: 'AOD (aerosol optical depth)', also: ['AOD', 'aerosol'], plain: 'How hazy the air is (dust, smoke). Very hazy air makes the satellite\'s methane reading less reliable.' },
  { term: 'CAMS', plain: 'A European computer model that estimates methane everywhere. It is a forecast, not a measurement.' },
  { term: 'Illustrative', plain: 'Drawn to help you picture it, not measured. For example the 3D plume shape on the map.' },
]
