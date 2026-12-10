// TypeScript's legacy Node resolver does not follow package subpath exports.
// Refer to the pinned SDK's own declarations for its official lightweight entry.
declare module '@sentry/node-core/light' {
  export {
    LightNodeClient,
    createTransport,
    defaultStackParser,
  } from '@sentry/node-core/build/types/light/index';
  export type { Event, StackFrame } from '@sentry/node-core/build/types/light/index';
}
