export const page = 65536;
export const maxKernelBytes = 128 * 1024 * 1024;
export function kernelFactory(binary: string) {
  let compiled: WebAssembly.Module | undefined;

  /** Share only the compiled code. Release each job's private memory with the job. */
  return function createKernel(bytes: number, usedBytes = 0) {
    // Page zero holds the kernel stack. The build checks that it fits.
    if (bytes + page + usedBytes > maxKernelBytes || typeof WebAssembly === 'undefined')
      return null;
    try {
      if (!compiled) {
        const source = atob(binary);
        compiled = new WebAssembly.Module(Uint8Array.from(source, (c) => c.charCodeAt(0)));
      }
      const memory = new WebAssembly.Memory({ initial: 1 + Math.ceil(bytes / page) });
      const instance = new WebAssembly.Instance(compiled, {
        env: { memory, hypot: Math.hypot, sin: Math.sin, cos: Math.cos },
      });
      return { memory, buffer: memory.buffer, exports: instance.exports };
    } catch {
      // Content policy or memory pressure can preclude WebAssembly.
      return null;
    }
  };
}
