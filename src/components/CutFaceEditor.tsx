import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { Focus, Minus, Plus } from 'lucide-react';
import {
  faceBounds,
  faceDistance,
  keyOutline,
  type CutFace,
  type CutKeys,
  type CutPoint,
} from '../core/cut';
import { IconButton } from './ui';

const path = (loop: CutPoint[]) => 'M' + loop.map(([x, y]) => x + ',' + -y).join('L') + 'Z';

export function CutFaceEditor({
  face,
  overall,
  keys,
  active,
  onSelect,
  onChange,
  disabled,
}: {
  face: CutFace;
  overall: CutFace;
  keys: CutKeys;
  active: number;
  onSelect: (index: number) => void;
  onChange: (centers: CutPoint[]) => void;
  disabled: boolean;
}) {
  const bounds = useMemo(() => faceBounds(overall), [overall]);
  const backdrop = useMemo(
    () => (overall === face ? '' : overall.map(path).join('')),
    [overall, face],
  );
  const outline = useMemo(() => face.map(path).join(''), [face]);
  const { left, bottom, width, height } = bounds;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<CutPoint>([0, 0]);
  const margin = Math.max(width, height) * 0.1;
  const w = (width + margin * 2) / zoom,
    h = (height + margin * 2) / zoom;
  const step = 10 ** Math.floor(Math.log10(Math.max(w, h) / 5));
  const centerX = left + width / 2 + pan[0],
    centerY = bottom + height / 2 + pan[1];
  const changeZoom = (next: number) => {
    // Keep a small off-center section in view when zooming in. Zooming all
    // the way out always restores the entire outline.
    const focus = face === overall ? bounds : faceBounds(face);
    const [x, y] = keys.centers[active] ?? [
      focus.left + focus.width / 2,
      focus.bottom + focus.height / 2,
    ];
    const clamp = (value: number, span: number) => {
      const limit = (span / 2 + margin) * (1 - 1 / next);
      return Math.min(limit, Math.max(-limit, value));
    };
    const follow = next > zoom && (face !== overall || !!keys.centers[active]);
    setPan([
      clamp(follow ? x - left - width / 2 : pan[0], width),
      clamp(follow ? y - bottom - height / 2 : pan[1], height),
    ]);
    setZoom(next);
  };
  const drag = useRef<{ index: number; start: CutPoint; origin: CutPoint } | null>(null);
  const point = (e: PointerEvent<SVGSVGElement>): CutPoint => {
    const screen = e.currentTarget.getScreenCTM()!;
    const local = new DOMPoint(e.clientX, e.clientY).matrixTransform(screen.inverse());
    return [local.x, -local.y];
  };
  const begin = (e: PointerEvent<SVGSVGElement>) => {
    if (disabled || !e.isPrimary || e.button !== 0) return;
    const start = point(e);
    const marker = (e.target as Element).closest('[data-key-index]');
    let index = -1;
    if (marker) index = Number(marker.getAttribute('data-key-index'));
    else if (faceDistance(face, ...start) > 0 && !e.shiftKey) {
      index = keys.centers.length;
      onChange([...keys.centers, start]);
    }
    if (index >= 0) onSelect(index);
    drag.current = { index, start, origin: index === -1 ? pan : (keys.centers[index] ?? start) };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (disabled || !drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { index, start, origin } = drag.current;
    const [x, y] = point(e);
    if (index === -1) {
      setPan([pan[0] + start[0] - x, pan[1] + start[1] - y]);
      return;
    }
    const next: CutPoint = [origin[0] + x - start[0], origin[1] + y - start[1]];
    onChange(keys.centers.map((p, i) => (i === index ? next : p)));
  };
  return (
    <div className="cut-face">
      <svg
        role="img"
        aria-label="Cut face and key positions"
        viewBox={`${centerX - w / 2} ${-centerY - h / 2} ${w} ${h}`}
        onPointerDown={begin}
        onPointerMove={move}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <defs>
          <pattern id="cut-grid" patternUnits="userSpaceOnUse" width={step} height={step}>
            <path
              d={`M${step} 0H0V${step}`}
              fill="none"
              stroke="currentColor"
              opacity={0.18}
              vectorEffect="non-scaling-stroke"
            />
          </pattern>
        </defs>
        {backdrop && (
          <path
            className="cut-section cut-inactive"
            d={backdrop}
            fillRule="evenodd"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <path
          className="cut-section"
          d={outline}
          fillRule="evenodd"
          vectorEffect="non-scaling-stroke"
        />
        <path d={outline} fillRule="evenodd" fill="url(#cut-grid)" pointerEvents="none" />
        {keys.centers.map(([x, y], i) => (
          <g
            key={i}
            data-key-index={i}
            className={i === active ? 'active' : ''}
            transform={`translate(${x} ${-y})`}
          >
            <path d={path(keyOutline(keys, keys.clearance))} vectorEffect="non-scaling-stroke" />
            <path d={path(keyOutline(keys))} vectorEffect="non-scaling-stroke" />
            <text
              textAnchor="middle"
              fontSize={keys.diameter * 0.38}
              y={keys.diameter * (keys.profile === 'D' ? 0.22 : 0.135)}
            >
              {i + 1}
            </text>
          </g>
        ))}
      </svg>
      <div className="cut-camera">
        <IconButton
          label="Zoom in on face"
          disabled={zoom >= 16}
          onClick={() => changeZoom(Math.min(16, zoom * 1.5))}
        >
          <Plus size={15} />
        </IconButton>
        <IconButton
          label="Zoom out of face"
          disabled={zoom <= 1}
          onClick={() => changeZoom(Math.max(1, zoom / 1.5))}
        >
          <Minus size={15} />
        </IconButton>
        <IconButton label="Reset face view" onClick={() => changeZoom(1)}>
          <Focus size={15} />
        </IconButton>
      </div>
      <div className="cut-legend">Grid {Number(step.toPrecision(3))} mm</div>
      <div className="cut-caption">Click the face to add a key · Drag a key to move it</div>
    </div>
  );
}
