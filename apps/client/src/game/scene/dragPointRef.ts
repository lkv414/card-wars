export interface DragPoint {
  x: number;
  z: number;
}

let currentDragPoint: DragPoint | null = null;

export function getDragPoint(): DragPoint | null {
  return currentDragPoint;
}

export function setDragPoint(point: DragPoint | null): void {
  currentDragPoint = point;
}
