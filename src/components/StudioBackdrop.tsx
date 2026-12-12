import { useEffect, useMemo, useState } from 'react';
import { Grid } from '@react-three/drei';
import { CanvasTexture, SRGBColorSpace } from 'three';
import { useXR } from '../core/xr-session';
import { useEditor } from '../core/store';

const key = 'kitbasher.dark-viewport';

// The backdrop belongs to the editor, independent of the assembly's lights and materials.
export function useDarkViewport() {
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem(key) === 'true';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setDark(!dark);
    try {
      localStorage.setItem(key, String(!dark));
    } catch {
      // The backdrop can still be changed for this session.
    }
  };
  return [dark, toggle] as const;
}

function Background({ dark }: { dark: boolean }) {
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    const context = canvas.getContext('2d')!;
    const gradient = context.createRadialGradient(256, 215, 0, 256, 215, 397);
    gradient.addColorStop(0, dark ? '#464b58' : '#f0f2f5');
    gradient.addColorStop(0.62, dark ? '#333844' : '#d4dae1');
    gradient.addColorStop(1, dark ? '#242831' : '#b9c1cb');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 512, 512);
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    return map;
  }, [dark]);
  useEffect(() => () => texture.dispose(), [texture]);
  return <primitive object={texture} attach="background" />;
}

export function StudioBackdrop({ dark }: { dark: boolean }) {
  const headset = useXR((s) => !!s.session);
  const passthrough = useXR((s) => s.passthrough);
  const grid = useEditor((s) => s.view.grid);
  return (
    <>
      {passthrough ? null : headset ? (
        <color attach="background" args={['#272a2f']} />
      ) : (
        <Background dark={dark} />
      )}
      {grid ? (
        <Grid
          name="studio-grid"
          position={[0, -0.07, 0]}
          args={[600, 600]}
          cellSize={10}
          sectionSize={50}
          cellThickness={0.68}
          sectionThickness={0.9}
          cellColor={dark || headset ? '#657084' : '#8c96a5'}
          sectionColor={dark || headset ? '#758094' : '#768294'}
          fadeFrom={0}
          fadeDistance={320}
          fadeStrength={1.65}
          infiniteGrid
        />
      ) : null}
    </>
  );
}
