import type { AtmosphereModel } from '../../src/core'
import { classifyEcho, lowEcho, ORG } from '../../src/core/organization'
import type { SquallSample } from '../../src/validation/squall'

const bands = [
  { fromKm: -100, toKm: -50 },
  { fromKm: -50, toKm: -20 },
  { fromKm: -20, toKm: 0 },
  { fromKm: 0, toKm: 20 },
]
const species = ['cloud', 'rain', 'ice', 'snow', 'graupel', 'hail'] as const

export function matureLine(sample: SquallSample, model: AtmosphereModel) {
  const { nx, ny, nz, layer, dx, dy, zs, hz } = model.grid
  const { rho, theta, q } = model.env
  const xKm = dx / 1000, yKm = dy / 1000, areaKm2 = xKm * yKm
  const echo = lowEcho(model)
  const echoes = classifyEcho(echo, nx, ny, xKm, yKm, [1, 0])
  const line = echoes.find(object => object.kind === 'line' || object.kind === 'bow')
  const organization = {
    leadingKind: echoes[0]?.kind ?? null,
    line: line ? { kind: line.kind, lengthKm: line.length, widthKm: line.width, stratiform: line.stratiform } : null,
  }
  if (!sample.front) return { organization, bands: [] }

  const frontX = Math.round(sample.front.km / xKm)
  // Match the front tracker: wrapped coordinates are relative to the nearest image of the front.
  const xByDistance = Array.from({ length: nx }, (_, x) => {
    const offset = x - frontX + nx / 2
    return (((offset % nx) + nx) % nx - nx / 2) * xKm
  })
  return {
    organization,
    bands: bands.map(band => {
      const columns: number[] = []
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const distance = xByDistance[x]
          if (distance >= band.fromKm && distance < band.toKm) columns.push(x + y * nx)
        }
      }
      let moderateEchoCells = 0, coreEchoCells = 0
      for (const c of columns) {
        if (echo[c] >= ORG.core) coreEchoCells++
        else if (echo[c] >= ORG.stratiform) moderateEchoCells++
      }
      const profile = Array.from({ length: nz }, (_, z) => {
        const offset = z * layer
        const ambientThetaV = theta[z] * (1 + .61 * q[z])
        let w = 0, thetaV = 0
        const mixingRatio = species.map(key => {
          const field = model[key]
          return columns.reduce((sum, c) => sum + field[offset + c], 0)
        })
        for (const c of columns) {
          const i = offset + c
          w += model.w[i]
          thetaV += model.theta[i] * (1 + .61 * model.q[i]) - ambientThetaV
        }
        const airMass = dx * dy * hz[z] * rho[z]
        return {
          zM: zs[z], hydrometeorKg: Object.fromEntries(species.map((key, i) => [key, mixingRatio[i] * airMass])),
          meanW: columns.length ? w / columns.length : null,
          meanThetaV: columns.length ? thetaV / columns.length : null,
        }
      })
      return {
        ...band, areaKm2: columns.length * areaKm2,
        moderateEchoKm2: moderateEchoCells * areaKm2, coreEchoKm2: coreEchoCells * areaKm2, profile,
      }
    }),
  }
}
