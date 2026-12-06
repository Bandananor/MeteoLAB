import type { Grid } from '../core/grid'
import { TINY_WATER } from '../core/model'

// One scratch buffer reused in command order. Each block sums up to 1024 cells.
export class GpuPositivity {
  private readonly sums: GPUBuffer
  private readonly weights: GPUBuffer
  private readonly pipelines: GPUComputePipeline[]
  private readonly blocks: number

  private readonly device: GPUDevice
  private readonly grid: Grid

  constructor(device: GPUDevice, grid: Grid, rho: ArrayLike<number>) {
    this.device = device
    this.grid = grid
    const { n, layer, nz, hz, dz } = grid
    this.blocks = Math.ceil(n / 1024)
    this.sums = device.createBuffer({ size: 16 * (this.blocks + 1), usage: 128 | 4 })
    this.weights = device.createBuffer({ size: 4 * nz, usage: 128 | 8 })
    device.queue.writeBuffer(this.weights, 0, Float32Array.from(hz, (h, z) => h / dz * rho[z]))
    const module = device.createShaderModule({ code: `
@group(0) @binding(0) var<storage, read_write> sums: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> q: array<f32>;
@group(0) @binding(2) var<storage, read> weight: array<f32>;
var<workgroup> tmp: array<vec4f, 128>;
fn reduce(t: u32, x: vec4f) -> vec4f {
  tmp[t] = x;
  for (var k = 64u; k > 0u; k >>= 1u) {
    workgroupBarrier();
    if (t < k) { tmp[t] += tmp[t+k]; }
  }
  workgroupBarrier();
  return tmp[0];
}
@compute @workgroup_size(128)
fn partial(@builtin(local_invocation_index) t: u32, @builtin(workgroup_id) b: vec3u) {
  var acc = vec4f(0);
  for (var j = t; j < 1024u; j += 128u) {
    let i = b.x * 1024u + j;
    if (i < ${n}u) {
      let x = q[i]; let mass = x * weight[i / ${layer}u];
      if (x < ${TINY_WATER}) { acc.x += mass; acc.z += max(0., -mass); }
      else { acc.y += mass; }
    }
  }
  let v = reduce(t, acc);
  if (t == 0u) { sums[b.x+1u] = v; }
}
@compute @workgroup_size(128)
fn total(@builtin(local_invocation_index) t: u32) {
  var acc = vec4f(0);
  for (var i = t+1u; i <= ${this.blocks}u; i += 128u) { acc += sums[i]; }
  let v = reduce(t, acc);
  if (t == 0u) {
    var scale = 0.;
    if (v.y > 0.) { scale = max(0., 1. + v.x / v.y); }
    sums[0] = vec4f(v.xyz, scale);
  }
}
@compute @workgroup_size(128)
fn correct(@builtin(global_invocation_id) id: vec3u) {
  let v = sums[0];
  if (id.x >= ${n}u || (v.x == 0. && v.z == 0.)) { return; }
  let x = q[id.x];
  q[id.x] = select(x * v.w, 0., x < ${TINY_WATER});
}` })
    this.pipelines = ['partial', 'total', 'correct'].map(entryPoint =>
      device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } }))
  }

  encode(enc: GPUCommandEncoder, q: GPUBuffer, read: GPUBuffer, offset: number) {
    const pass = enc.beginComputePass()
    const counts = [this.blocks, 1, Math.ceil(this.grid.n / 128)]
    this.pipelines.forEach((pipeline, i) => {
      const buffers = [[this.sums, q, this.weights], [this.sums], [this.sums, q]][i]
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }))
      pass.dispatchWorkgroups(counts[i])
    })
    pass.end()
    enc.copyBufferToBuffer(this.sums, 0, read, offset, 16)
  }
}
