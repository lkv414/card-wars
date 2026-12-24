/** Strictly local-dev gate for /sandbox and /design-lab routes and UI entries. */
export function isLocalDevHost(): boolean {
  if (typeof location === 'undefined') return false;
  return location.hostname === '127.0.0.1' || location.hostname === 'localhost';
}
