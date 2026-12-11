import { useLayoutEffect, useRef, useState } from 'react';

const limits = {
  left: { label: 'parts panel', min: 254, max: 420, fraction: 0.19, normalMax: 314 },
  right: { label: 'inspector', min: 292, max: 480, fraction: 0.22, normalMax: 354 },
};

export function PanelDivider({ side }: { side: keyof typeof limits }) {
  const divider = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number; previous: number | null } | null>(null);
  const key = `kitbasher.panel-width.${side}`;
  const { min, max, fraction, normalMax, label } = limits[side];
  const [available, setAvailable] = useState(window.innerWidth);
  const [preferred, setPreferred] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(key));
      if (Number.isFinite(stored) && stored >= min) return stored;
    } catch {
      // Resizing still works without persistent storage.
    }
    return null;
  });
  // Share the space beyond the minimum layout equally, keeping the canvas usable
  // even if the user maximized both panels on a much wider screen.
  const maximum = Math.min(max, min + Math.max(0, Math.floor((available - 1020) / 2)));
  const standard = Math.round(Math.min(normalMax, fraction * available));
  const clamp = (value: number) => Math.max(min, Math.min(value, maximum));
  const width = clamp(preferred ?? standard);
  const direction = side === 'left' ? 1 : -1;
  useLayoutEffect(() => {
    const resize = () => setAvailable(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useLayoutEffect(() => {
    // Only the divider re-renders during a drag. The dock uses the same CSS width.
    const workspace = divider.current!.closest<HTMLElement>('.workbench')!;
    workspace.style.setProperty(`--${side}`, `${width}px`);
    return () => {
      workspace.style.removeProperty(`--${side}`);
    };
  }, [side, width]);
  const commit = (value: number | null) => {
    setPreferred(value);
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(value));
    } catch {
      // Keep the chosen width for this session.
    }
  };
  return (
    <div
      ref={divider}
      className={`panel-divider divider-${side}`}
      role="separator"
      aria-label={`Resize ${label}`}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={maximum}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      tabIndex={0}
      title={`Drag to resize ${label}. Double-click to reset.`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        drag.current = { x: event.clientX, width, previous: preferred };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        setPreferred(clamp(Math.round(start.width + direction * (event.clientX - start.x))));
      }}
      onLostPointerCapture={() => {
        if (drag.current && preferred !== drag.current.previous) commit(preferred);
        drag.current = null;
      }}
      onPointerCancel={() => {
        if (drag.current) setPreferred(drag.current.previous);
        drag.current = null;
      }}
      onDoubleClick={() => commit(null)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit(null);
        else if (event.key === 'Home') commit(min);
        else if (event.key === 'End') commit(maximum);
        else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          commit(clamp(width + (event.key === 'ArrowRight' ? 10 : -10) * direction));
        } else return;
        event.preventDefault();
      }}
    />
  );
}
