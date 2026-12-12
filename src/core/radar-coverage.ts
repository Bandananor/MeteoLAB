// Inner edge of the first displayed gate, in ground metres (the PPI bin coordinate).
// WSR-88D: Level II first centre 2125 m minus half a 250 m gate.
// https://www.atmos.albany.edu/daes/atmclasses/atm350_2025/core/week13/radarAnimation.html
// DWD: model the Essen filter_simple volume, sweep 01, 2026-12-12 09:36 UTC.
// The first gate is undetect throughout. Other sites (e.g. BOO) can differ.
// RaXPol: assume one unavailable gate for the short-pulse configuration.
// This is not a measured instrument limit. DMRL-C retains its previous coverage.
export const MIN_RANGE = { wsr88d: 2000, dwd: 250, x: 75, dmrl: 0 } as const
