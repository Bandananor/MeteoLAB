import { dewpointAt, Environment, KAPPA, MIN_SOUNDING_TOP, soundingProfile, type Grid, type SimConfig, type SoundingLevel } from '../core'

const HANDLE_PRESSURES = [925, 850, 750, 650, 550, 450, 350, 250, 150]

/** Sample the actual starting environment, including the column used above the model top. */
export function sampleInitialSounding(env: Environment, height: number): SoundingLevel[] {
  const top = Math.ceil(Math.max(MIN_SOUNDING_TOP, height + 2000))
  const heights = Array.from({ length: Math.ceil(top / 100) }, (_, i) => i * 100).concat(top)
  return heights.map(z => {
    const p = env.pressureAt(z), t = env.temperatureEnv(z), qv = env.qEnv(z), [u, v] = env.windUV(z)
    return { z, p, t, td: Math.min(t, dewpointAt(qv, p)), qv, u, v }
  })
}

export function temperatureHandles(levels: readonly SoundingLevel[]): number[] {
  const indices = new Set([0])
  for (const pressure of HANDLE_PRESSURES) {
    if (pressure * 100 >= levels[0].p || pressure * 100 <= levels[levels.length - 1].p) continue
    const i = levels.findIndex(l => l.p <= pressure * 100)
    indices.add(Math.abs(levels[i].p - pressure * 100) < Math.abs(levels[i - 1].p - pressure * 100) ? i : i - 1)
  }
  return [...indices]
}

/** Change temperature with a triangular taper in log pressure. Keep moisture, wind and all levels outside its support. */
export function editTemperature(levels: SoundingLevel[], handles: readonly number[], handle: number, change: number) {
  if (!Number.isFinite(change) || !change) return levels
  const center = handles[handle], lower = handles[handle - 1] ?? 0
  const upper = handles[handle + 1] ?? levels.findIndex(l => l.p <= 10_000)
  const stop = upper > center ? upper : levels.length - 1
  const logPc = Math.log(levels[center].p)
  let modified = false
  const edited = levels.map((level, i) => {
    if (i < lower || i > stop) return level
    const weight = i === center ? 1 : i < center
      ? (Math.log(levels[lower].p) - Math.log(level.p)) / (Math.log(levels[lower].p) - logPc)
      : (Math.log(level.p) - Math.log(levels[stop].p)) / (logPc - Math.log(levels[stop].p))
    if (!weight) return level
    const t = Math.max(level.td ?? -120, -120, Math.min(60, level.t + weight * change))
    if (t === level.t) return level
    modified = true
    return { ...level, t }
  })
  return modified ? edited : levels
}

/** Match the model's hydrostatic and stability preparation, and expose its adjustment notes for the preview. */
export function prepareEditedSounding(levels: SoundingLevel[], config: SimConfig, grid: Grid) {
  const prepared = soundingProfile({ levels }, grid.height + 2000)
  // The sampler can create roundoff-sized stability corrections that round to 0.0 K in the notes.
  const adjusted = levels.some(l => Math.abs(prepared.profile.theta(l.z) - (l.t + 273.15) * (1e5 / l.p) ** KAPPA) >= .05)
  return { env: new Environment(config, grid, prepared.profile), notes: adjusted ? prepared.notes : [] }
}
