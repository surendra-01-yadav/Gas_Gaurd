# Map engine evaluation (2026-11-19)

**Decision: keep CesiumJS as the only map engine.** Mapbox GL JS and Apple MapKit JS were evaluated for the redesign. Neither is added: a second engine would double the map code paths and the bundle without a capability the product needs.

## What the product needs from the map

| Requirement | Used by |
|---|---|
| A 3D globe that opens zoomed out (rotating Earth) | Explore landing state |
| Satellite, hybrid, street, topographic and night imagery | Map-style menu |
| Terrain with exaggeration; 3D buildings; photorealistic 3D tiles | Map-style menu, live ground view |
| Geodesic measurement (distance and area on the WGS84 ellipsoid) | Explore tool palette |
| Drawn AOIs: point-radius, rectangle, polygon; state and administrative-area selection | Explore, live workstation |
| GeoJSON layers with thousands of cells (Sentinel-5P footprints, reference plumes, monitors) | Evidence layers |
| Custom 3D primitives: illustrative plume particles, wind vectors, footprint outlines | Live workstation |
| 2D/3D morph, fullscreen, reset view | Camera controls |
| Works without paid keys (degrades when the Cesium ion token is absent) | Local research deployment |

## Comparison

| Criterion | CesiumJS (current) | Mapbox GL JS v3 | Apple MapKit JS 6 |
|---|---|---|---|
| Licence and cost | Apache-2.0; ion token optional (terrain, OSM Buildings, Google 3D Tiles) | Proprietary licence since v2; an access token is required and billed per map load | Apple Developer Program membership and a signed JWT are required; usage quotas apply |
| True 3D globe | Yes (WGS84 ellipsoid) | Globe projection, but rendering stays 2.5D | No; 2D map with limited 3D city views |
| Terrain and 3D buildings | World Terrain, OSM Buildings, Google Photorealistic 3D Tiles | Terrain DEM and fill-extrusion buildings; no photorealistic mesh | Limited to Apple's 3D cities |
| Geodesic measurement | Native ellipsoid geodesics (`EllipsoidGeodesic`, polygon area on the ellipsoid) | Needs Turf.js; planar or great-circle approximations | Needs external code |
| Custom 3D primitives (plume particles, wind) | Native primitives and particle systems | Custom WebGL layer, more work | Not supported |
| Existing investment | About 2,750 lines (CesiumGlobe, LiveEarth) plus QA suites (`qa-3d`, `qa-explore`, `qa-live`) | Rewrite of both maps and their QA | Rewrite; feature gaps |
| Offline or no-token operation | Bundled Natural Earth II imagery; Esri, OSM, CARTO and GIBS without keys | Not without a token | Not without a token |
| Bundle | Cesium is already code-split (`CesiumGlobe` chunk) | Roughly 200+ KB gzip more if added alongside Cesium (estimate, not measured here) | +SDK script |

## Why not run two engines

Mapbox's main advantage is smoother 2D vector styling. In this product the 2D view is used for context only, and Cesium already provides it through the 2D morph and the street/topographic imagery. Two engines would mean:
- two picking, drawing and AOI implementations to keep consistent;
- two sets of credentials;
- a larger bundle.

That conflicts with the requirement not to slow the application.

## What the redesign changed in the map layer (Cesium kept)

- **Light theme.** The black star field was replaced with a pale sky (`backgroundColor #eef3f9`; skybox, sun and moon hidden). The atmosphere halo and ground atmosphere are kept.
- **Floating glass map controls.** The map style, view controls, tool palette and camera stack follow CSS variables (`--map-top`, `--map-left`, `--map-right`, `--map-bottom`), so they move when the side panels open or close and never sit under a panel.
- **Unchanged:** all imagery modes, terrain, buildings, photoreal tiles, measurement, drawing, picking, geodesic maths and the `window.__gaspViewer` QA hook.

## Revisit if

- vector-tile styling of infrastructure becomes a core need (for example authoritative pipeline geometry); or
- the project moves to a hosted deployment with a paid map budget.

## Re-evaluation after the remaining features (2026-11-19, second round)

This round covered street-level context, the 3D plume and the analysis pages. The decision is unchanged: **CesiumJS only**.

| Criterion | CesiumJS | Mapbox GL JS v3 | Apple MapKit JS |
|---|---|---|---|
| Satellite imagery over India | Esri World Imagery and Bing/ion imagery work today (verified visually at state, city and street zoom) | Mapbox Satellite: good global coverage (not benchmarked here; needs a token) | Apple satellite imagery (not benchmarked here; needs a developer token) |
| Terrain / 3D buildings | World Terrain, OSM Buildings, Google Photorealistic 3D Tiles (`qa-3d` 15/15) | Terrain DEM + extruded buildings | 3D only in selected cities |
| Street-level imagery | None built in; provided separately through the Mapillary backend proxy | None built in (Mapillary is a separate SDK and token) | **Look Around**: coverage in India is not documented as available. Needs MapKit JS with an Apple Developer Program membership and a server-signed JWT |
| Scientific overlays (GeoJSON cells, particle plume, wind) | Native; already implemented | GeoJSON layers native; particles need a custom WebGL layer | Overlays limited; no particle systems |
| Geodesic accuracy | WGS84 ellipsoid geodesics | Web-Mercator rendering; geodesics need Turf | Web-Mercator |
| Performance and memory (measured in this project) | Lazy chunk; plume restyling without a rebuild; 7 layers at once 9/9 | — (not run) | — (not run) |
| Pricing / credentials | Free (Apache-2.0); optional ion token already configured | Token and per-load pricing | Developer Program membership and JWT signing key |

**Street-level decision**
- Use **Mapillary** (CC BY-SA, a free token) through the existing backend proxy.
- Neither alternative is adopted:
  - Apple Look Around would add a second map SDK, a paid membership and JWT infrastructure, with no confirmed coverage in India.
  - Google Street View's licence does not allow this use without a paid key.

**To enable Mapillary:** add `MAPILLARY_TOKEN=...` to `backend/.env` and restart the API. The token is never sent to the browser.
