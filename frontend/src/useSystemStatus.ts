import { api } from './api';
import type { SystemStatus } from './types';
import { useLoad } from './useLoad';

/**
 * FSM's own status (Docker, DNS and public IP, version and updates), refreshed every
 * 15 seconds. Null until it first loads, or if it can't be read.
 */
export function useSystemStatus(): SystemStatus | null {
  return useLoad(() => api.systemStatus(), [], { every: 15_000, onError: 'silent' }).data;
}
