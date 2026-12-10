// Expose only the SDK functions chvm needs to the lazily loaded bundle chunk.
export { LightNodeClient, createTransport, defaultStackParser } from '@sentry/node-core/light';
