export const initRuntime: (dataDir: string, downloadDir: string, cacheDir: string) => string;
export const registerClient: (clientId: string) => void;
export const unregisterClient: (clientId: string) => void;
export const emitClientEvent: (clientId: string, eventType: string, payloadJson: string) => void;
export const startCommand: (clientId: string, requestId: string, cmd: string, payloadJson: string) => string;
export const pollEventsFor: (clientId: string) => string;
export const pollEvents: () => string;
export const invokeCommand: (cmd: string, payloadJson: string) => string;
