import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../core/store';

/** Read-only input to the part tree, overlays and solvers. A lighting edit leaves it intact. */
export function useAssembly() {
  return useEditor(useShallow(({ scene: { lighting: _, ...assembly } }) => assembly));
}
