/** Ask the browser for the performance adapter. It can still follow the OS GPU assignment. */
export const requestPerformanceAdapter = () => navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })

export function adapterDetails(adapter: GPUAdapter) {
  const { vendor = '', architecture = '', device = '', description = '' } = adapter.info ?? {}
  return {
    name: description || [vendor, architecture, device].filter(Boolean).join(' ') || 'WebGPU',
    key: vendor || architecture || device || description ? JSON.stringify([vendor, architecture, device, description]) : '',
  }
}
