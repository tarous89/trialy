// Set by the Platform build only. The existing website and panel keep their own transport.
declare const __PLATFORM_REBUILD__: boolean
export const platformBuild = typeof __PLATFORM_REBUILD__ !== 'undefined' && __PLATFORM_REBUILD__
