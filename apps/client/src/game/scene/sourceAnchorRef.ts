/**
 * Mutable DOM-ref bridge between R3F's SourceAnchorBridge (inside <Canvas>)
 * and AnchoredPromptLayer (in the DOM HUD overlay). Avoids React state
 * updates inside useFrame so camera/3D projection causes zero re-renders.
 */
export interface AnchorSlot {
  el: HTMLDivElement | null;
}

export const sourceAnchorSlot: AnchorSlot = { el: null };

export function registerSourceAnchorElement(el: HTMLDivElement | null): void {
  sourceAnchorSlot.el = el;
}
