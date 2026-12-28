/**
 * Orders hand cards according to a client-side `savedOrder`, preserving existing positions
 * and appending any newly drawn cards in server order.
 */
export function orderHandCards<T extends { instanceId: string }>(
  hand: readonly T[],
  savedOrder: readonly string[],
): T[] {
  if (hand.length <= 1 || savedOrder.length === 0) return hand.slice();

  const byId = new Map<string, T>();
  for (const card of hand) {
    byId.set(card.instanceId, card);
  }

  const ordered: T[] = [];
  const placed = new Set<string>();

  for (const id of savedOrder) {
    const card = byId.get(id);
    if (card && !placed.has(id)) {
      ordered.push(card);
      placed.add(id);
    }
  }

  for (const card of hand) {
    if (!placed.has(card.instanceId)) {
      ordered.push(card);
    }
  }

  return ordered;
}

/**
 * Returns a new order array with `instanceId` moved to clamped `toIndex`.
 */
export function moveHandCard(
  order: readonly string[],
  instanceId: string,
  toIndex: number,
): string[] {
  const fromIndex = order.indexOf(instanceId);
  if (fromIndex < 0) return order.slice();

  const clampedTarget = Math.max(0, Math.min(order.length - 1, toIndex));
  if (clampedTarget === fromIndex) return order.slice();

  const next = order.slice();
  const [item] = next.splice(fromIndex, 1);
  next.splice(clampedTarget, 0, item!);
  return next;
}
