// Optional. Normal web and server builds use the small checked-in modules.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const [name, exports] of Object.entries({
  packing: ['search', 'matches', 'faces', 'sequence', 'vertices'],
  proximity: ['sweep'],
  refine: [
    'ring',
    'gather',
    'sharpen',
    'pairs',
    'bias',
    'logWeights',
    'bilateral',
    'fit',
    'relax',
    'ball',
    'diffuse',
    'fair',
    'laplace',
    'bendBlur',
    'loss',
    'equations',
    'noise',
    'nearbyPatches',
  ],
  spatial: ['build', 'refit'],
  topology: ['weld', 'fits', 'normals', 'extents', 'radius2'],
  warp: ['solve', 'assemble', 'rotate', 'nearest', 'normalSum', 'flat', 'skin', 'localize'],
})) {
  const dir = mkdtempSync(join(tmpdir(), `kitbasher-${name}-`));
  const object = join(dir, 'kernel.o');
  const wasm = join(dir, 'kernel.wasm');
  const options = { cwd: root, stdio: 'inherit' };
  try {
    execFileSync(
      process.env.CLANG || 'clang',
      [
        '--target=wasm32-unknown-unknown',
        '-O3',
        ...(name !== 'proximity' ? ['-msimd128'] : []),
        '-ffp-contract=off',
        '-ffreestanding',
        '-fno-builtin',
        '-nostdlib',
        '-c',
        `native/${name}.c`,
        '-o',
        object,
      ],
      options,
    );
    execFileSync(
      process.env.WASM_LD || 'wasm-ld',
      [
        '--no-entry',
        '--strip-all',
        ...exports.map((fn) => '--export=' + fn),
        '--import-memory',
        '--stack-first',
        '-z',
        'stack-size=65536',
        '--export=__heap_base',
        object,
        '-o',
        wasm,
      ],
      options,
    );
    const bytes = readFileSync(wasm);
    const memory = new WebAssembly.Memory({ initial: 2 });
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
      env: { memory, hypot: Math.hypot, sin: Math.sin, cos: Math.cos },
    });
    if (instance.exports.__heap_base.value > 65536)
      throw new Error(name + ' kernel exceeds its reserved page');
    // Inline the bytes for synchronous access in Vite workers and the Node bundles.
    writeFileSync(
      join(root, `src/core/${name}-wasm.ts`),
      `// Generated from native/${name}.c by scripts/build-geometry-wasm.mjs.\n` +
        "export default '" +
        bytes.toString('base64') +
        "';\n",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
