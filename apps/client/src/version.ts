// Fallback version synchronized by tools/bump-version.mjs; Vite injects live git version via define.
declare const __CW_APP_VERSION__: string | undefined;
declare const __CW_BUILD_TIME__: string | undefined;
declare const __CW_GIT_COMMIT__: string | undefined;

export const APP_VERSION: string =
  typeof __CW_APP_VERSION__ !== 'undefined' ? __CW_APP_VERSION__ : 'v3.1.186';
export const BUILD_TIME: string =
  typeof __CW_BUILD_TIME__ !== 'undefined' ? __CW_BUILD_TIME__ : '2026-12-26T11:18:44.242Z';
export const GIT_COMMIT: string =
  typeof __CW_GIT_COMMIT__ !== 'undefined' ? __CW_GIT_COMMIT__ : '46b07d6b';
