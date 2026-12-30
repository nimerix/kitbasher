/** Per-weld ranges of corner offsets, ordered by face even at a duplicated STL seam. */
export interface CornerIncidence {
  cornerStart: Uint32Array<ArrayBuffer>;
  incidentCorners: Uint32Array<ArrayBuffer>;
}

export function buildCornerIncidence(
  weldOf: Uint32Array,
  weldCount: number,
  corners: ArrayLike<number>,
): CornerIncidence {
  const cornerStart = new Uint32Array(weldCount + 1);
  for (let corner = 0; corner < corners.length; corner++) cornerStart[weldOf[corners[corner]]]++;
  for (let weld = 0; weld < weldCount; weld++) cornerStart[weld + 1] += cornerStart[weld];
  const incidentCorners = new Uint32Array(corners.length);
  for (let corner = corners.length - 1; corner >= 0; corner--)
    incidentCorners[--cornerStart[weldOf[corners[corner]]]] = corner;
  return { cornerStart, incidentCorners };
}

/** A stroke can replace faces and append new ones. Every affected weld
 * records its final set of incident faces, including both ends of a split.
 * Untouched welds keep exactly the same corner IDs in the same order. */
export function updateCornerIncidence(
  weldOf: Uint32Array,
  weldCount: number,
  corners: ArrayLike<number>,
  previous: CornerIncidence,
  edits: ReadonlyMap<number, ReadonlySet<number>>,
): CornerIncidence {
  // A sequential scan wins when sorting and walking many changed fans.
  let affected = 0;
  for (const faces of edits.values()) {
    affected += Math.max(1, faces.size);
    if (affected * 32 > corners.length) return buildCornerIncidence(weldOf, weldCount, corners);
  }

  const cornerStart = new Uint32Array(weldCount + 1);
  const incidentCorners = new Uint32Array(corners.length);
  const old = previous.cornerStart;
  let next = 0;
  let written = 0;
  const copyUntil = (end: number) => {
    if (end <= next) return;
    const start = old[next] ?? previous.incidentCorners.length;
    const stop = old[end] ?? previous.incidentCorners.length;
    const shift = written - start;
    incidentCorners.set(previous.incidentCorners.subarray(start, stop), written);
    for (let i = next; i < end; i++) cornerStart[i] = (old[i] ?? stop) + shift;
    written += stop - start;
  };
  for (const weld of Uint32Array.from(edits.keys()).sort()) {
    copyUntil(weld);
    cornerStart[weld] = written;
    // One face can have multiple corners at this weld. An edit can also
    // reinsert a face out of order, which changes floating-point normal sums.
    for (const face of edits.get(weld)!)
      for (let i = face * 3; i < face * 3 + 3; i++)
        if (weldOf[corners[i]] === weld) incidentCorners[written++] = i;
    incidentCorners.subarray(cornerStart[weld], written).sort();
    next = weld + 1;
  }
  copyUntil(weldCount);
  cornerStart[weldCount] = written;
  return { cornerStart, incidentCorners };
}
