import { Buffer } from 'buffer/'
import Bunzip from 'seek-bzip'
import { bzipHeader, Level2Error, MAX_ARCHIVE_BYTES, MAX_DECODED_BYTES, readLevel2, type ArchiveError, type Level2Volume } from './nexrad'

// seek-bzip uses Buffer in its decoder. Only this worker needs the browser implementation.
Object.assign(globalThis, { Buffer })

export type Level2Response = { volume: Level2Volume } | { error: ArchiveError }
const scope = self as unknown as { postMessage(message: Level2Response, transfer?: Transferable[]): void }

function bunzip(bytes: Uint8Array, limit: number) {
  let out = new Uint8Array(Math.min(limit, 64 * 1024)), length = 0
  Bunzip.decode(bytes, {
    writeByte(value: number) {
      if (length >= limit) throw new Level2Error('large')
      if (length === out.length) {
        const larger = new Uint8Array(Math.min(limit, out.length * 2))
        larger.set(out)
        out = larger
      }
      out[length++] = value
    },
  }, true)
  return out.subarray(0, length)
}

async function ungzip(file: File) {
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader(), chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.length
      if (total > MAX_DECODED_BYTES) throw new Level2Error('large')
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length }
  return out
}

self.addEventListener('message', async ({ data: file }: MessageEvent<File>) => {
  try {
    if (file.size > MAX_ARCHIVE_BYTES) throw new Level2Error('large')
    const magic = new Uint8Array(await file.slice(0, 3).arrayBuffer())
    let bytes = magic[0] === 31 && magic[1] === 139 ? await ungzip(file) : new Uint8Array(await file.arrayBuffer())
    if (bzipHeader(bytes)) bytes = bunzip(bytes, MAX_DECODED_BYTES)
    const volume = readLevel2(bytes, bunzip)
    scope.postMessage({ volume }, volume.sweeps.flatMap(sweep => sweep.radials.map(ray => ray.gates.buffer)))
  } catch (error) {
    scope.postMessage({ error: error instanceof Level2Error ? error.code : 'format' })
  }
})
