---
title: GasGuard AI
emoji: 🛰️
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
short_description: Satellite methane anomaly screening for India
---

# GasGuard AI

This app screens atmospheric methane anomalies over India using Sentinel-5P (TROPOMI) observations. A user picks an
area on a 3D globe, and the system reports which grid cells show unusual methane compared with their own history,
together with independent evidence. An experimental XGBoost classifier ranks plume-like cells.

**Scientific limits.**
- An anomaly is not a confirmed leak.
- "No anomaly detected" is not a clearance.
- The 3D plume is illustrative.
- Model scores are rankings, not probabilities.

**Source code:** https://github.com/surendra-01-yadav/Gas_Gaurd

**Live investigations** fetch the newest Sentinel-5P data through Google Earth Engine at request time, so they take
one to three minutes. When Earth Engine is unavailable, the app reports LIVE DATA UNAVAILABLE and never substitutes
archive data.
