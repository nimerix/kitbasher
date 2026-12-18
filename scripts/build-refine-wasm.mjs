// Optional. Normal web and server builds use the small checked-in module.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'kitbasher-refine-'));
const object = join(dir, 'refine.o');
const wasm = join(dir, 'refine.wasm');
const options = { cwd: root, stdio: 'inherit' };
try {
  execFileSync(
    process.env.CLANG || 'clang',
    [
      '--target=wasm32-unknown-unknown',
      '-O3',
      '-ffp-contract=off',
      '-ffreestanding',
      '-fno-builtin',
      '-nostdlib',
      '-c',
      'native/refine.c',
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
      '--export=ring',
      '--export=gather',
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
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { memory } });
  if (instance.exports.__heap_base.value > 65536)
    throw new Error('Refine kernel exceeds its reserved page');
  // Inline the bytes for synchronous access in Vite workers and the Node bundles.
  writeFileSync(
    join(root, 'src/core/refine-wasm.ts'),
    '// Generated from native/refine.c by scripts/build-refine-wasm.mjs.\n' +
      "export default '" +
      bytes.toString('base64') +
      "';\n",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
