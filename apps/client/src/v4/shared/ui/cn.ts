export type ClassValue = string | false | null | undefined | ClassValue[];

/** Lightweight className joiner with zero runtime dependencies. */
export function cn(...inputs: ClassValue[]): string {
  const parts: string[] = [];
  for (const item of inputs) {
    if (!item) continue;
    if (Array.isArray(item)) {
      const nested = cn(...item);
      if (nested) parts.push(nested);
    } else {
      parts.push(item);
    }
  }
  return parts.join(' ');
}
