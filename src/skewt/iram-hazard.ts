import { EPS } from '../core/constants'
import type { Environment } from '../core/environment'
import type { StormIndices } from '../core/kinematics'
import { heightOf, type ParcelIndices } from '../core/sounding'

export type IramHazard = 'PDS TOR' | 'TOR' | 'MRGL TOR' | 'SVR' | 'MRGL SVR' | 'NONE'

interface HazardInputs {
  storm: Pick<StormIndices, 'effective' | 'stpEffective' | 'stp' | 'srh01' | 'scp' | 'shear06'>
  surfaceLcl: number
  mixedLayerLcl: number
  mixedLayerCin: number
  stormRelativeWind46: number
  shear08: number
  lapse01: number
  lowMidRh: number
}

const KNOT = .514444

/** Tornado environment criteria adapted from SHARPpy 1.4 possible_watch, using MeteoLab indices in SI units. */
export function classifyIramHazard(input: HazardInputs): IramHazard {
  const { storm, surfaceLcl, mixedLayerLcl, mixedLayerCin, stormRelativeWind46, shear08, lapse01, lowMidRh } = input
  const { effective, stpEffective, stp: stpFixed, srh01, scp, shear06 } = storm
  if (!effective) return 'NONE'
  if (effective.base === 0) {
    if (stpEffective >= 3 && stpFixed >= 3 && srh01 >= 200 && effective.srh >= 200 &&
      stormRelativeWind46 >= 15 * KNOT && shear08 > 45 * KNOT &&
      surfaceLcl < 1000 && mixedLayerLcl < 1200 && lapse01 >= 5 && mixedLayerCin < 50) return 'PDS TOR'

    if ((stpEffective >= 3 || stpFixed >= 4) && mixedLayerCin < 125) return 'TOR'
    const significantStp = stpEffective >= 1 || stpFixed >= 1
    const supportiveFlow = stormRelativeWind46 >= 15 * KNOT || shear08 >= 40 * KNOT
    const moistUnstableProfile = lowMidRh >= 60 && lapse01 >= 5
    if (significantStp && mixedLayerCin < 50 && (supportiveFlow || moistUnstableProfile)) return 'TOR'

    const marginalStp = (stpEffective >= .5 && effective.srh >= 150) || (stpFixed >= .5 && srh01 >= 150)
    if ((significantStp && mixedLayerCin < 150) || (marginalStp && mixedLayerCin < 50)) return 'MRGL TOR'
  }

  // The existing IRAM severe-storm guidance also applies to elevated effective inflow.
  if (scp >= 1 && shear06 >= 20) return 'SVR'
  return scp >= .5 ? 'MRGL SVR' : 'NONE'
}

/** Pressure-weighted mean RH, in percent. */
function meanLayerRh(env: Environment, height: number, bottom: number, top: number) {
  if (env.pressureAt(height) > top) return NaN
  const vaporPressure = (mixingRatio: number, pressure: number) => pressure * mixingRatio / (EPS + mixingRatio)
  let sum = 0, weight = 0
  for (let pressure = bottom - 250; pressure > top; pressure -= 500) {
    const z = heightOf(env, pressure, height)
    const saturated = env.qsatP(env.temperatureEnv(z), pressure)
    sum += pressure * 100 * vaporPressure(env.qEnv(z), pressure) / vaporPressure(saturated, pressure)
    weight += pressure
  }
  return sum / weight
}

export function iramHazardFromSounding(env: Environment, height: number, parcels: ParcelIndices, storm: StormIndices) {
  const surfacePressure = env.pressureAt(0)
  const [stormU, stormV] = storm.rightMover
  let stormRelativeWind46 = NaN
  if (height >= 6000) {
    // The layer-mean vector is pressure weighted before taking its storm-relative speed.
    let sumU = 0, sumV = 0, sumWeight = 0
    for (let z = 4000; z < 6000; z += 100) {
      const p = env.pressureAt(z + 50), weight = p * (env.pressureAt(z) - env.pressureAt(z + 100))
      const [u, v] = env.windUV(z + 50)
      sumU += u * weight
      sumV += v * weight
      sumWeight += weight
    }
    stormRelativeWind46 = Math.hypot(sumU / sumWeight - stormU, sumV / sumWeight - stormV)
  }
  const [u0, v0] = env.windUV(0)
  const [u8, v8] = env.windUV(Math.min(8000, height))
  const virtualTemp = (z: number) => {
    const q = env.qEnv(z)
    return (env.temperatureEnv(z) + 273.15) * (1 + q / EPS) / (1 + q)
  }
  return classifyIramHazard({
    storm,
    surfaceLcl: (parcels.sb.lcl ?? Infinity) * 1000,
    mixedLayerLcl: (parcels.ml.lcl ?? Infinity) * 1000,
    mixedLayerCin: parcels.ml.cin,
    stormRelativeWind46,
    shear08: height >= 8000 ? Math.hypot(u8 - u0, v8 - v0) : NaN,
    lapse01: height >= 1000 ? virtualTemp(0) - virtualTemp(1000) : NaN,
    lowMidRh: (meanLayerRh(env, height, surfacePressure, surfacePressure - 10_000) +
      meanLayerRh(env, height, surfacePressure - 15_000, surfacePressure - 35_000)) / 2,
  })
}
