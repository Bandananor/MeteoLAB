import type { SoundingLevel } from './soundingfile'
import type { FrontConfig } from './fronts'
import type { ZoneConfig } from './zones'
import type { AdvectionChange } from './largescale'
import type { TerrainConfig } from './terrain'

export type SurfaceType = 'grass' | 'dry' | 'water' | 'urban'

/** The processes a run can switch off (SimConfig.off). */
export const PROCESSES = ['evaporation', 'loading', 'coriolis', 'surface'] as const
export type Process = (typeof PROCESSES)[number]
/** Whether a process is on in a configuration. */
export const processOn = (c: { off?: readonly Process[] }, p: Process) => !c.off?.includes(p)

export interface SimConfig {
  surfaceTemp: number; lapseLow: number; lapseMid: number; lapseUpper: number; tropopause: number; stratoWarming: number
  rhSurface: number; rhLow: number; rhMid: number; rhUpper: number
  wind0: number; wind3: number; wind6: number; wind10: number; windDir0: number; windDir3: number; windDir6: number; windDir10: number
  /** Optional wind nodes at 0.5 and 1 km (speed, direction) for a curved low-level hodograph; absent nodes are skipped. */
  wind05?: number; wind1?: number; windDir05?: number; windDir1?: number
  /**
   * Optional capping inversion (the lid over a "loaded gun" boundary layer): base height, km, and the temperature rise
   * across it, K (0 or absent = no cap). Above the inversion the extra warmth fades out over 2 km, giving the steep
   * lapse rate of an elevated mixed layer.
   */
  capHeight?: number; capStrength?: number
  /**
   * Optional night inversion, K (0 or absent = none) for a run that starts at dawn: the ground air is this much colder
   * than the day profile, the deficit falling linearly to 0 at 400 m (NIGHT_DEPTH); the vapour is the day profile's (up
   * to 97 % humidity). Without a thermal the sun has to burn the inversion off before anything grows.
   */
  nightInversion?: number
  /** Optional depth of a well-mixed moist boundary layer, km: the surface mixing ratio holds up to it (0 or absent = off). */
  moistLayer?: number
  /** Microphysics; overrides AtmosphereModel.microphysics (default with ice) when set (the UI switch). */
  microphysics?: 'warm' | 'ice'
  /**
   * 2: two-moment NSSL microphysics (rain2m.ts, ice2m.ts: mass and number of the drops, graupel and hail, their volume);
   * 'rain1m-ice2m': experimental CPU mode with one-moment rain and two-moment graupel and hail.
   * absent: one-moment (the default, the author's decision of 22.11.2026). STORMLAB_RAIN2M / STORMLAB_ICE2M still set it in Node.
   */
  moments?: number | 'rain1m-ice2m'
  /** Electrification and lightning (2.3; with the ice microphysics only); default on. */
  lightning?: boolean
  /** Transport scheme; overrides AtmosphereModel.transport (default WENO) when set (the UI switch). */
  transport?: 'semi-lagrangian' | 'weno'
  /**
   * A real sounding instead of the slider profile (roadmap 2.2; soundingfile.ts): its levels from the station up and
   * a name to show (station, time). Takes over temperature, humidity and wind; checked when it is loaded
   * (soundingProfile throws on one that ends below MIN_SOUNDING_TOP).
   */
  sounding?: { name?: string; levels: SoundingLevel[] }
  /** An analytic environment instead of the slider profile: 'weisman-klemp' (WK82 sounding, 16 g/kg, quarter-circle hodograph, one thermal). */
  profile?: 'weisman-klemp'
  /**
   * The Weisman-Klemp profile's own numbers instead of the scenario's (profiles.ts weismanKlemp; absent = 16 g/kg, an
   * 8 m/s quarter circle, 30 m/s at 6 km): the regime map (src/regime/) changes its moisture and shear as WK82 did.
   */
  weismanKlemp?: { qvMax?: number; radius?: number; u6?: number; depth?: number }
  /**
   * The domain moves with the storm (default, absent = true): the model works in a frame moving at domainMotion(env), so
   * the storm stays inside instead of leaving on one side and coming back on the other into its own cold pool.
   */
  followStorm?: boolean
  /**
   * The domain's velocity over the ground (u, v, m/s) when it follows the storm, instead of domainMotion(env) (the Bunkers
   * right mover or the mean wind): for a squall line, whose gust front runs well ahead of any single-cell motion.
   * Null explicitly selects automatic motion, overriding a scenario's prescribed vector.
   */
  frameMotion?: readonly [number, number] | null
  /**
   * Domain size (absent = 'standard'): 48 x 36 km, or 96 x 72 km at the same resolution (about 4x slower), the user's own
   * size ('custom'), or the mesoscale mode ('meso': up to 288 x 216 km at 2 km spacing, see mesoGrid).
   */
  domain?: 'standard' | 'large' | 'custom' | 'meso'
  /** The domain's own size with domain 'custom' or 'meso': [width, depth], km (customGrid: steps of 12 and 9 km, 24-144 by 18-108; mesoGrid: steps of 24 and 18 km, 96-288 by 72-216). */
  domainSize?: [number, number]
  /**
   * Height of the domain's top, km (absent = 18.9): the same 50 levels stretched from 100 m at the ground. The tropics
   * need ~22 km, so the sponge (from 2.5 km above the tropopause, see AtmosphereModel.physics) still has room over a
   * ~16 km tropopause.
   */
  top?: number
  /**
   * Horizontal grid spacing, km (absent = the domain's own: 1.2 x 1.125 km), the same in x and y: the domain keeps its
   * size and gets more columns (roadmap C2, A2: 0.5 km is ~5x the columns, 0.25 km ~22x). The vertical levels stay.
   */
  spacing?: number
  latitude: number; turbulence: number; hour: number; solarMax: number; soilMoisture: number; surfaceType: SurfaceType
  /**
   * Optional city in the middle of the domain (fixed to the ground): its radius, km (0 or absent = none). Inside it the
   * surface is 'urban' (low albedo, little evaporation, most of the energy into sensible heat), outside the chosen surface
   * type, with a 1 km transition; an urban heat island that heats its own column more and can start storms over itself.
   * Only the energy balance changes; friction keeps the chosen surface's roughness.
   */
  city?: number
  /**
   * Zones of the environment on the map (2.4, zones.ts): polygons fixed to the ground with their own air near the ground
   * (warmer or cooler, moister or drier, fading out by 1.5 km), kept by a gentle pull inside them; absent = none.
   */
  zones?: ZoneConfig[]
  /**
   * A moving front (2.5, fronts.ts): cold or warm, its contrast, the depth and slope of the cold air, speed and heading;
   * absent = none. With a front the side boundaries are relaxed (unless set): the cold air mass would otherwise come
   * round the periodic domain as a second front.
   */
  frontLine?: FrontConfig
  /**
   * Large-scale advection (2.6, largescale.ts): changes of temperature or vapour in layers over hours, added to the whole
   * domain at a steady rate; absent = the environment stays as it started.
   */
  largeScale?: AdvectionChange[]
  /** Day of the year (1-365) for the sun's declination; absent = an equinox (sunrise 06:00, sunset 18:00). */
  dayOfYear?: number
  speed: number; seed: number; bubble: number
  /** Horizontal e-folding radius of the starting thermals, km (absent = 4.2: a broad thermal, ~8 km across). */
  bubbleRadius?: number
  /**
   * A maintained stationary front (K; 0 or absent = none): north of the domain's middle line, from the western edge to
   * 60 % of the width (it ends there over ~3 km), the air near the ground is kept this much colder (fading out by 1.5 km, a 3 km transition), by relaxation with a 30 min time scale on the cold
   * side only — large-scale forcing standing in for the synoptic flow that holds a real front in place. The storm's own
   * outflow still spreads freely. The front ends inside the domain so the cells that train along it leave its end and
   * decay there, not in the side zone (with a front through the whole domain the rain piled up at the eastern zone). Replaces the starting thermals by a row of weak ones on the warm side of the front.
   */
  front?: number
  /**
   * Side boundaries (absent = 'periodic'): what leaves on one side comes back on the other; or 'relaxed': in a 12 km
   * zone along the domain's edges the air is pulled back to the environment (theta — with the front, if any —, vapour and wind to the profile,
   * w, cloud and precipitation to zero), so the storm takes in fresh environmental air instead of its own outflow and
   * anvil coming round — for long runs of large systems (the quasi-stationary MCS). 'relaxed-x': only the western and
   * eastern edges (a squall line along y stays infinite, periodic in y).
   */
  edges?: 'periodic' | 'relaxed' | 'relaxed-x'
  /**
   * How convection starts (absent = 'thermals': one or two warm thermals): 'line' — a north-south row of thermals across
   * the whole domain through its middle, each a little stronger or weaker at random (so the line breaks into cells), as
   * in the idealised squall lines of Rotunno, Klemp and Weisman (1988). 'nudge' — no thermal: the updraught in the
   * domain's middle is pulled towards `nudge` m/s for the first minutes (NUDGE; Naylor & Gilmore 2012, CM1's updraft
   * nudging), which starts a storm through a cap a warm thermal cannot break (the real soundings, roadmap E10).
   * 'line-thermal' and 'cold-pool' — the squall-line starts of the reference studies, the same all along y (model.ts
   * LINE_THERMAL: CM1 iinit 8, a 2 K line thermal 20 km wide and 3 km deep; COLD_POOL: CM1 iinit 2, -6 K at the ground to
   * 0 at 2.5 km west of the middle), with ±0.2 K noise.
   * 'ellipsoid' — the one thermal of Weisman (1993), 10 km wide and 1.4 km deep (model.ts ELLIPSOID), a third of the way in.
   * In the mesoscale mode absent means 'nudge' (startOf): on 2 km a thermal does not start a storm.
   */
  start?: 'thermals' | 'line' | 'nudge' | 'line-thermal' | 'cold-pool' | 'ellipsoid'
  /** The updraught the nudging aims at, m/s (absent = NUDGE.w), with start 'nudge'. */
  nudge?: number
  /**
   * Single-storm mode (roadmap E10): one start in the domain's middle (one thermal, or the nudging), no sun and no random
   * perturbations of the air or the ground, so the storm alone grows from its environment — as the idealised experiments
   * of CM1 and Weisman-Klemp are run, and as grid (A2) and regime (D1) studies need: no neighbours started by chance.
   */
  single?: boolean
  /**
   * Cloud shadows on the ground's heating (absent = true; roadmap B10): the sunlight reaching each column is cut by the
   * condensate along the ray towards the sun (AtmosphereModel.sunNow), so an anvil shades the thermals under it. false:
   * the sun heats the whole domain as under a clear sky (before 2.11).
   */
  shade?: boolean
  /**
   * The heat budget (roadmap D2; for studies in Node, not in the interface): one tracer per process of theta's change
   * (AtmosphereModel.budget), carried and mixed as theta is, so theta' anywhere — the cold pool under the RFD — splits
   * into what each process gave the air on its way there and where the air came from. Costs 8 more transported fields.
   */
  budget?: boolean
  /**
   * Processes switched off for a lesson (3.0 block Ж, step 3; absent: all on): 'evaporation' — rain does not evaporate
   * (no evaporative cold pool); 'loading' — rain, snow, graupel and hail do not weigh on the air's buoyancy (cloud
   * water and ice still do; the dynamics then runs on the CPU); 'coriolis' — no Coriolis force on the departures from
   * the environment's wind; 'surface' — no sensible and latent heat fluxes from the ground.
   */
  off?: readonly Process[]
  /**
   * Terrain (3.0 block Д; terrain.ts): a hill, a ridge or a plateau rising into the grid as solid nodes (an immersed
   * boundary). Step 1: the projection keeps the air out of it; the transport and the surface fluxes at the slope come next.
   * The GPU path is off with terrain.
   */
  terrain?: TerrainConfig
  /**
   * The rain's size distribution intercept, mm^-1 m^-3 as the literature gives it (absent = Marshall-Palmer's 8000; roadmap
   * D1, D2): an experiment setting for series and links, not in the interface — AtmosphereModel.rainIntercept, 100-20000.
   */
  rainN0?: number
  /**
   * A shift of the starting thermals, m east and north: an ensemble member's (src/ensemble/member.ts) — where exactly
   * the first thermal rises is as uncertain as the sounding.
   */
  startOffset?: readonly [number, number]
}

/**
 * Surface properties: shortwave albedo; share of the available energy that goes into sensible heat when the surface is
 * fully wet (`sensible`); moisture availability at 45 % soil moisture (`evap`, water is always fully wet); share of the
 * net radiation stored in the ground or water (`storage`); aerodynamic roughness length (`roughness`, m).
 */
export const SURFACES: Record<SurfaceType, { albedo: number; sensible: number; evap: number; storage: number; roughness: number }> = {
  grass: { albedo: .2, sensible: .42, evap: .75, storage: .1, roughness: .03 },
  dry: { albedo: .3, sensible: .72, evap: .15, storage: .15, roughness: .01 },
  water: { albedo: .08, sensible: .18, evap: 1, storage: .5, roughness: .0002 },
  urban: { albedo: .16, sensible: .78, evap: .08, storage: .3, roughness: 1 },
}
