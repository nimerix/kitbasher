import type { BufferGeometry } from 'three';
import { geometryKey } from './geometry-transfer';
import { buffersOf } from './history-budget';
import type { MeshProcessOptions } from './mesh-processing';

export interface MeshPreview {
  key: string;
  geometry: BufferGeometry;
  error: number | null;
}

export function previewKey(source: BufferGeometry, options: MeshProcessOptions) {
  const settings =
    options.mode === 'decimate'
      ? [options.ratio, options.error, options.lockBorder]
      : [options.resolution];
  return JSON.stringify([geometryKey(source), options.mode, ...settings]);
}

/** Own only discarded dialog results. Taking a result transfers ownership
 * back to the dialog, which can then give the geometry to the scene. */
export class MeshPreviews {
  private readonly recent: { preview: MeshPreview; bytes: number }[] = [];

  take(key: string) {
    const index = this.recent.findIndex((item) => item.preview.key === key);
    if (index !== -1) return this.recent.splice(index, 1)[0].preview;
  }

  keep(preview: MeshPreview) {
    const limit = 16 * 1024 * 1024;
    let bytes = 0;
    for (const buffer of buffersOf([preview.geometry])) bytes += buffer.byteLength;
    if (bytes > limit) {
      preview.geometry.dispose();
      return;
    }
    // Preserve the two most recent choices when both fit.
    while (this.recent.length > 1 || (this.recent[0]?.bytes ?? 0) + bytes > limit)
      this.recent.pop()!.preview.geometry.dispose();
    this.recent.unshift({ preview, bytes });
  }

  dispose() {
    for (const { preview } of this.recent) preview.geometry.dispose();
    this.recent.length = 0;
  }
}
