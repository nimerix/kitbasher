/** The practice file and both screenshots use Scout's actual torso and shoulder surfaces. */
export async function prepareSnapCapture() {
  const { createSample } = await import('/src/core/sample.ts');
  const { useEditor } = await import('/src/core/store.ts');
  const { sceneFileBlob } = await import('/src/core/scene-file.ts');
  const sample = createSample();
  const part = (id) => sample.parts.find((p) => p.id === id);
  const scene = {
    name: 'Scout shoulder',
    parts: [
      {
        ...part('shoulder-R'),
        position: [34, 82, 0],
        snaps: [{ id: 'tip', kind: 'point', point: [-6, 0, 0] }],
      },
      {
        ...part('torso'),
        snaps: [
          { id: 'socket', kind: 'point', point: [15.5, 6, 0] },
          {
            id: 'rail',
            kind: 'line',
            points: [
              [15.5, -2, 0],
              [15.5, -8, 0],
            ],
          },
        ],
      },
      part('head'),
    ],
    joints: sample.joints.filter((j) => j.id === 'joint-neck'),
  };
  const editor = useEditor.getState();
  editor.setScene(scene);
  editor.setView({ projection: 'orthographic', clip: { enabled: true, overlap: 0.1 } });
  editor.select('torso');
  editor.setTool('snaps');
  editor.focus('front', true);
  const file = await sceneFileBlob(scene);
  return Array.from(new Uint8Array(await file.arrayBuffer()));
}
