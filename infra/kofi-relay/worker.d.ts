import type { StoredKofiEvent } from '../../scripts/kofi-append.ts';

export interface RelayEnv {
  KOFI_VERIFICATION_TOKEN?: string;
  GITHUB_TOKEN?: string;
  GITHUB_OWNER?: string;
  GITHUB_REPO?: string;
}

declare const worker: {
  fetch(request: Request, env?: RelayEnv): Promise<Response>;
};

export default worker;
export function parsePayload(rawBody: string): Record<string, unknown> | null;
export function toStoredEvent(payload: Record<string, unknown>): Promise<StoredKofiEvent>;
