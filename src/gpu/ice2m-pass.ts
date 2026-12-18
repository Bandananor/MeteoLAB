// Opt-in G4 experiment. Reuse buffers across steps. No device or scratch is allocated in the normal simulation.
import { Ice2mBatch, ICE_STRIDE } from '../core/ice2m-batch'
import type { Grid } from '../core/grid'
import { iceLevel, iceProcessesWGSL } from './ice2m-processes'

type Shape = Pick<Grid, 'nx' | 'ny' | 'nz'>
type Levels = { exner: ArrayLike<number>; p: ArrayLike<number>; rho: ArrayLike<number> }
const MAP_READ = 1, COPY_SRC = 4, COPY_DST = 8, STORAGE = 128

const code = /* wgsl */`${iceProcessesWGSL}
@group(0) @binding(0) var<storage, read_write> cells: array<IceCell>;
@group(0) @binding(1) var<storage, read> levels: array<vec4f>;

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&cells)) { return; }
  let z = 1u + 2u * (i / u32(levels[0].x));
  cells[i] = ice2mProcesses(cells[i], levels[z], levels[z+1u], levels[0].y);
}`

export class GpuIce2m {
  readonly batch: Ice2mBatch
  private readonly device: GPUDevice
  private readonly pipeline: GPUComputePipeline
  private readonly bind: GPUBindGroup
  private readonly data: GPUBuffer
  private readonly env: GPUBuffer
  private readonly read: GPUBuffer
  private readonly levels: Float32Array<ArrayBuffer>
  private readonly result: Float32Array<ArrayBuffer>

  static async create(device: GPUDevice, grid: Shape) {
    const module = device.createShaderModule({ code })
    const issues = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
    if (issues.length) throw new Error(issues.map(m => m.lineNum + ' ' + m.message).join('\n'))
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } })
    return new GpuIce2m(device, pipeline, grid)
  }

  private constructor(device: GPUDevice, pipeline: GPUComputePipeline, { nx, ny, nz }: Shape) {
    this.device = device
    this.pipeline = pipeline
    const n = nx * ny * nz, size = ICE_STRIDE * n * 4
    if (size > device.limits.maxStorageBufferBindingSize || Math.ceil(n / 64) > device.limits.maxComputeWorkgroupsPerDimension) {
      throw new Error('Ice batch exceeds WebGPU limits')
    }
    this.batch = new Ice2mBatch(n)
    this.result = new Float32Array(ICE_STRIDE * n)
    this.levels = new Float32Array(4 + 8 * nz)
    this.levels[0] = nx * ny
    this.data = device.createBuffer({ size, usage: STORAGE | COPY_SRC | COPY_DST })
    this.env = device.createBuffer({ size: this.levels.byteLength, usage: STORAGE | COPY_DST })
    this.read = device.createBuffer({ size, usage: MAP_READ | COPY_DST })
    this.bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [this.data, this.env].map((buffer, binding) => ({ binding, resource: { buffer } })) })
  }

  /** The returned view is valid until the next dispatch. */
  async run({ exner, p, rho }: Levels, dt: number) {
    const { device, data, read, batch, levels } = this
    if (4 + 8 * rho.length !== levels.length || exner.length !== rho.length || p.length !== rho.length) {
      throw new Error('Incompatible ice levels')
    }
    levels[1] = dt
    for (let z = 0; z < rho.length; z++) levels.set(iceLevel(exner[z], p[z], rho[z]), 4 + 8 * z)
    device.queue.writeBuffer(data, 0, batch.cells)
    device.queue.writeBuffer(this.env, 0, levels)
    const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass()
    pass.setPipeline(this.pipeline)
    pass.setBindGroup(0, this.bind)
    pass.dispatchWorkgroups(Math.ceil(batch.cells.length / ICE_STRIDE / 64))
    pass.end()
    encoder.copyBufferToBuffer(data, 0, read, 0, batch.cells.byteLength)
    device.queue.submit([encoder.finish()])
    await read.mapAsync(MAP_READ)
    try { this.result.set(new Float32Array(read.getMappedRange())) } finally { read.unmap() }
    return this.result
  }

  destroy() {
    this.data.destroy()
    this.read.destroy()
    this.env.destroy()
  }
}
