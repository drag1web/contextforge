export const VERSION: string;
export function digest(bytes: Uint8Array | string): string;
export function random(): string;
export function equal(left: unknown, right: unknown): boolean;
export function proof(secret: string, values: readonly unknown[]): string;
export function requestHeaders(secret: string, instance: string, method: string, resource: string, bytes: Uint8Array | string, issued?: number, nonce?: string): Record<string, string>;
export function replyProof(secret: string, instance: string, nonce: string, status: number, bytes: Uint8Array | string): string;
export function allowedRequest(method: unknown, resource: unknown): boolean;
export function isDocumentFailure(code: unknown): code is string;
