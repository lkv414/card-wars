export interface TablePoint {
  x: number;
  z: number;
}

export interface BoardRaycastBridge {
  projectScreenToTable: (clientX: number, clientY: number) => TablePoint | null;
  setPointerWorld: (pt: TablePoint | null) => void;
  getPointerWorld: () => TablePoint | null;
  invalidate: () => void;
}

let pointerWorld: TablePoint | null = null;
let projector: ((clientX: number, clientY: number) => TablePoint | null) | null = null;
let invalidator: (() => void) | null = null;

/** Mutable singleton bridge connecting R3F raycasting and 2D overlays without React re-renders. */
export const boardRaycastRef: BoardRaycastBridge = {
  projectScreenToTable: (clientX, clientY) => (projector ? projector(clientX, clientY) : null),
  setPointerWorld: (pt) => {
    pointerWorld = pt;
  },
  getPointerWorld: () => pointerWorld,
  invalidate: () => {
    invalidator?.();
  },
};

export function registerBoardRaycast(
  nextProjector: (clientX: number, clientY: number) => TablePoint | null,
  nextInvalidator: () => void,
): () => void {
  projector = nextProjector;
  invalidator = nextInvalidator;
  return () => {
    if (projector === nextProjector) projector = null;
    if (invalidator === nextInvalidator) invalidator = null;
    pointerWorld = null;
  };
}
