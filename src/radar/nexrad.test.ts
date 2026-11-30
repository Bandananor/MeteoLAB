import { expect, it } from 'vitest'
import { Level2Error, readLevel2, reflectivityLookup } from './nexrad'

const writeTag = (bytes: Uint8Array, at: number, text: string) => {
  for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i)
}
const unusedBzip = () => { throw new Error('Expected uncompressed data') }

function radial(azimuth: number, elevation: number, status: number, word = 8) {
  const recordStart = 12, payloadStart = recordStart + 16, moment = payloadStart + 36, values = moment + 28
  const data = new Uint8Array(values + 4 * word / 8), view = new DataView(data.buffer)
  view.setUint16(recordStart, (data.length - recordStart) / 2)
  view.setUint8(recordStart + 3, 31)
  writeTag(data, payloadStart, 'KTLX')
  view.setUint32(payloadStart + 4, 1234)
  view.setUint16(payloadStart + 8, 4)
  view.setFloat32(payloadStart + 12, azimuth)
  view.setUint8(payloadStart + 20, 1)
  view.setUint8(payloadStart + 21, status)
  view.setUint8(payloadStart + 22, 1)
  view.setFloat32(payloadStart + 24, elevation)
  view.setUint16(payloadStart + 30, 1)
  view.setUint32(payloadStart + 32, moment - payloadStart)
  writeTag(data, moment, 'DREF')
  view.setUint16(moment + 8, 4)
  view.setInt16(moment + 10, 1000)
  view.setInt16(moment + 12, 250)
  view.setUint8(moment + 19, word)
  view.setFloat32(moment + 20, 2)
  view.setFloat32(moment + 24, 66)
  if (word === 8) data.set([0, 1, 106, 116], values)
  else [0, 1, 106, 116].forEach((value, i) => view.setUint16(values + 2 * i, value))
  return data
}

function archive(...radials: Uint8Array[]) {
  const bytes = new Uint8Array(24 + radials.reduce((sum, data) => sum + data.length, 0))
  writeTag(bytes, 0, 'AR2V0006.')
  writeTag(bytes, 20, 'KTLX')
  let offset = 24
  for (const data of radials) { bytes.set(data, offset); offset += data.length }
  return bytes
}

it('decodes reflectivity, missing gates, azimuth gaps and supplemental cuts', () => {
  const result = readLevel2(archive(radial(359.8, 0.4, 3), radial(90, 0.6, 2, 16), radial(0, 0.5, 0)), unusedBzip)
  expect(result.station).toBe('KTLX')
  expect(result.sweeps.map(sweep => sweep.radials.length)).toEqual([2, 1])
  expect(result.sweeps[0].elevation).toBeCloseTo(0.5)
  expect(result.sweeps[0].time).toBe(Date.UTC(1970, 0, 4, 0, 0, 1, 234))
  const sample = reflectivityLookup(result.sweeps[0])
  expect(sample(0, 1500)).toBe(20)
  expect(sample(1750, 0)).toBe(25)
  expect(sample(0, 1000)).toBeNaN()
  expect(sample(0, 1250)).toBeNaN()
  expect(sample(0, -1500)).toBeNaN()
  expect(sample(0, 2000)).toBeNaN()
})

it('rejects a truncated record and a corrupt moment pointer', () => {
  const data = radial(0, 0.5, 3)
  expect(() => readLevel2(archive(data).slice(0, -1), unusedBzip)).toThrow(Level2Error)
  new DataView(data.buffer).setUint32(12 + 16 + 32, 1_000_000)
  expect(() => readLevel2(archive(data), unusedBzip)).toThrow('format')
})
