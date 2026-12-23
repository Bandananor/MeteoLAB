// Usage: node tools/gpucheck.mjs <Chrome executable> [Chrome flags...]
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

const [chrome, ...flags] = process.argv.slice(2)
const rainTiming = process.env.METEOLAB_RAIN_TIMING === '1'
// METEOLAB_EXCHANGE_SNAPSHOT=<2M snapshot> runs a paired hardware benchmark.
const snapshot = process.env.METEOLAB_EXCHANGE_SNAPSHOT
// METEOLAB_ICE_STEP=1 selects G4, 2 adds secondary ice, 3 also adjusts saturation and crystal number. All compare with CPU and G3.
// Run two uninterrupted trajectories from Classic T+40 instead of resetting each step.
const lightning = process.env.METEOLAB_ICE_TRAJECTORY === 'p3'
const lightningSteps = Number(process.env.METEOLAB_FLASH_STEPS ?? 10)
if (lightning && (!Number.isInteger(lightningSteps) || lightningSteps < 1 || lightningSteps > 200)) {
  throw new Error('METEOLAB_FLASH_STEPS must be an integer from 1 to 200')
}
const icMode = process.env.METEOLAB_IC_AUDIT
if (icMode && (!['control', 'paired'].includes(icMode) || process.env.METEOLAB_ICE_TRAJECTORY !== '1')) {
  throw new Error('Use METEOLAB_IC_AUDIT=control or paired with METEOLAB_ICE_TRAJECTORY=1')
}
const trajectory = lightning || process.env.METEOLAB_ICE_TRAJECTORY === '1'
const mixed = trajectory || process.env.METEOLAB_ICE_STEP === '3'
const secondary = mixed || process.env.METEOLAB_ICE_STEP === '2'
const iceStep = secondary || process.env.METEOLAB_ICE_STEP === '1'
if (iceStep && !snapshot) throw new Error('Set METEOLAB_EXCHANGE_SNAPSHOT for the G4 step')
// METEOLAB_ICE_STAGE=<post-snow.json.gz> checks the isolated 2M graupel/hail kernel.
const iceStage = process.env.METEOLAB_ICE_STAGE
if ([snapshot, iceStage, rainTiming].filter(Boolean).length > 1) throw new Error('Select one gpucheck mode')
const snapshotId = snapshot || iceStage ? crypto.randomUUID() : ''
if (!chrome) throw new Error('Usage: node tools/gpucheck.mjs <Chrome executable> [Chrome flags...]')

function validate(result) {
  if (result.unavailable) throw new Error(`WebGPU unavailable: ${result.unavailable}`)
  if (result.error || result.stepFailed) throw new Error(result.error || result.stepFailed)
  if (trajectory) {
    const run = result.exchange
    const expected = lightning ? lightningSteps : 200
    if (run?.steps !== expected || run.time !== 2400 + expected * 3 || run.dispatches?.length !== 2 || run.dispatches.some(n => n !== expected)) throw new Error('Incomplete ice trajectory')
    console.log(JSON.stringify(run))
    return
  }
  if (iceStage) {
    const stage = result.iceStage
    if (!stage?.storm || !stage.probes || !stage.secondary || !stage.mixed) throw new Error('Missing ice stage results')
    console.log(JSON.stringify(stage))
    for (const test of [stage.storm, stage.probes, stage.secondary, stage.mixed]) {
      if (!test.nodes || test.flagMismatches !== 0 || Object.keys(test.fields).length !== 15) throw new Error('Ice stage coverage or wet flags')
      for (const [key, row] of Object.entries(test.fields)) {
        if (!Number.isFinite(row.relative) || row.relative > 5e-3) throw new Error(key + ' outside ice stage tolerance: ' + row.relative)
      }
      if (!Number.isFinite(test.maxWaterFraction) || test.maxWaterFraction > 8 * 2 ** -23 ||
          !Number.isFinite(test.relativeWaterError) || test.relativeWaterError > 5e-3) throw new Error('Ice stage water budget')
    }
    return
  }
  if (snapshot) {
    if (!result.exchange?.samples?.length) throw new Error('Missing exchange timings')
    const { samples, differences } = result.exchange
    console.log(JSON.stringify(result.exchange))
    if (samples.length !== 11 || (iceStep && samples.some(s => !s.candidate?.ice?.down))) throw new Error('Incomplete exchange run')
    const comparisons = { g3Cpu: differences }
    if (iceStep) {
      if (result.exchange.iceStep?.secondary !== secondary || result.exchange.iceStep.mixed !== mixed) throw new Error('Wrong ice step')
      comparisons[secondary ? 'g5Cpu' : 'g4Cpu'] = result.exchange.iceStep?.againstCpu
      comparisons[secondary ? 'g5G3' : 'g4G3'] = result.exchange.iceStep?.againstGpu
      if (secondary) {
        if (samples.some(s => !s.g4?.ice?.down)) throw new Error('Missing G4 reference')
        comparisons.g5G4 = result.exchange.iceStep.againstG4
      }
      for (const sample of samples) for (const name of secondary ? ['cpu', 'gpu', 'g4', 'candidate'] : ['cpu', 'gpu', 'candidate']) {
        const b = sample.budgets?.[name]
        if (!Number.isFinite(b?.waterDriftKg) || !Number.isFinite(b?.chargeDriftC)) throw new Error('Invalid step budget ' + name)
      }
    }
    for (const [name, fields] of Object.entries(comparisons)) {
      if (!fields?.pressure || Object.keys(fields).length !== 26) throw new Error('Incomplete comparison ' + name)
      for (const [key, { relative }] of Object.entries(fields)) {
        const tolerance = key === 'pressure' ? 3e-3 : 5e-3
        if (!Number.isFinite(relative) || relative > tolerance) throw new Error(name + ' ' + key + ' outside full-step tolerance: ' + relative)
      }
    }
    return
  }
  if (rainTiming) {
    if (!result.timings?.length) throw new Error('No hardware timings')
    console.log(result.adapter, JSON.stringify(result.timings))
    return
  }
  console.log('2M rain:', result.rain2m)
  console.log('2M sedimentation:', JSON.stringify(result.momentFall))
  const fullStep = result.fullStep
  const errors = [...result.errors, ...result.ellipticErrors, ...result.dynamicsErrors, ...fullStep.errors]
  if (errors.length) throw new Error(`WebGPU errors: ${errors.join('\n')}`)
  console.log(`WebGPU adapter: ${result.adapter}; ${result.grid}; T+${result.minutes} min`)

  const values = (section, keys) => keys.map(key => [key, section[key]])
  const fields = (rows, key) => rows.map(row => [row.field, row[key]])
  // Allow float32 roundoff relative to small changes (rain charge and pressure corrections in particular).
  // The SwiftShader baseline at T+10 min peaks at 0.37% for transport and 0.09% for whole-step pressure.
  const groups = [
    ['Transport tendency', 1e-2, fields(result.fields, 'maxRel')],
    ['Scalar RK3', 1e-2, fields(result.step.fields, 'maxRelOfChange')],
    ['Face projection', 2e-4, values(result.faces, ['mx', 'my', 'mz', 'divLeftGpu'])],
    ['Pressure projection', 2e-3, values(result.pressure, ['duRel', 'dvRel', 'dwRel', 'divLeftGpu'])],
    ['Step dynamics', 1e-2, fields(result.dynamics.fields, 'maxRelOfChange')],
    ['Full step', 5e-3, fields(fullStep.rows.filter(row => row.steps === 1), 'maxRelOfChange')],
    ['Full step pressure', 3e-3, values(fullStep, ['pressureRel'])],
  ]
  let passed = true
  for (const [name, limit, measurements] of groups) {
    if (!measurements.length) throw new Error(`${name}: no measurements`)
    const score = value => Number.isFinite(value) ? value : Infinity
    const [field, value] = measurements.reduce((worst, row) => score(row[1]) > score(worst[1]) ? row : worst)
    const ok = score(value) <= limit
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${field} = ${Number.isFinite(value) ? value.toExponential(3) : 'non-finite'}, tolerance ${limit.toExponential(1)}`)
    passed &&= ok
  }
  if (!passed) process.exitCode = 1
}

const { promise: report, resolve: accept, reject: fail } = Promise.withResolvers()
const server = await createServer({
  configLoader: 'runner',
  base: '/',
  server: { host: '127.0.0.1', port: 0, watch: null },
  plugins: [{
    name: 'gpucheck-report',
    configureServer({ middlewares }) {
      if (snapshotId) middlewares.use('/' + snapshotId, async (_req, res, next) => {
        try {
          const data = await readFile(iceStage || snapshot)
          if (iceStage) res.setHeader('Content-Encoding', 'gzip')
          res.end(data)
        } catch (error) { next(error) }
      })
      if (trajectory) middlewares.use('/' + snapshotId + '-sample', async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405).end(); return }
        try {
          let body = ''
          for await (const chunk of req) body += chunk
          console.log(JSON.stringify(JSON.parse(body)))
          res.writeHead(204).end()
        } catch (error) { res.writeHead(400).end(); fail(error) }
      })
      middlewares.use('/__gpucheck', async (req, res) => {
        if (req.method !== 'POST') { res.writeHead(405).end(); return }
        try {
          let body = ''
          for await (const chunk of req) body += chunk
          const result = JSON.parse(body)
          res.writeHead(204).end()
          accept(result)
        } catch (error) {
          res.writeHead(400).end()
          fail(error)
        }
      })
    },
  }],
})

let browser, closed, profile, timer
let stderr = ''
try {
  await server.listen()
  const { port } = server.httpServer.address()
  profile = await mkdtemp(join(tmpdir(), 'stormlab-gpucheck-'))
  const url = `http://127.0.0.1:${port}/tests/bench/gpucheck.html?report=1&minutes=10&steps=1${rainTiming ? '&rainTiming' : ''}`
  browser = spawn(chrome, [
    '--headless=new', '--enable-unsafe-webgpu', ...(rainTiming || snapshotId ? ['--enable-gpu'] : ['--use-webgpu-adapter=swiftshader']),
    '--no-first-run', `--user-data-dir=${profile}`, ...flags,
    snapshotId ? url + (iceStage ? '&iceStage=' : '&exchange=') + snapshotId + (lightning ? '&trajectory=p3&flashSteps=' + lightningSteps : trajectory ? '&trajectory' + (icMode ? '&ic=' + icMode : '') : '') + (mixed ? '&iceStep=3' : secondary ? '&iceStep=2' : iceStep ? '&iceStep=1' : '') : url,
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  browser.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000) })
  browser.on('error', fail)
  closed = new Promise(resolve => browser.once('close', code => {
    fail(new Error(`Chrome closed before the benchmark reported (exit ${code})`))
    resolve()
  }))
  timer = setTimeout(() => fail(new Error('Timed out waiting for the WebGPU benchmark')), trajectory ? 600_000 : 180_000)
  validate(await report)
} catch (error) {
  console.error(error)
  if (stderr) console.error(stderr)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
    if (process.platform === 'win32') spawnSync('powershell.exe', ['-NoProfile', '-Command', `Stop-Process -Id ${browser.pid} -Force -ErrorAction SilentlyContinue`], { windowsHide: true })
    else browser.kill()
  }
  await closed
  await server.close()
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
