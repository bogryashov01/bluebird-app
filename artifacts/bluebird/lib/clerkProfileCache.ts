import { useSyncExternalStore } from 'react';
import type { ProductionUserProfile } from './productionAuthApi';

type ClerkProfileCacheEntry = {
  clerkUserId: string;
  profile: ProductionUserProfile;
  revision: number;
};

let revision = 0;
let entry: ClerkProfileCacheEntry | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): ClerkProfileCacheEntry | null {
  return entry;
}

export function getClerkProfileRevision(): number {
  return revision;
}

export function readClerkProfile(clerkUserId: string | null | undefined): ProductionUserProfile | null {
  if (!clerkUserId || entry?.clerkUserId !== clerkUserId) return null;
  return entry.profile;
}

/** The confirmed Main API profile for the signed-in account, if one is cached. */
export function useClerkProfile(clerkUserId: string | null | undefined): ProductionUserProfile | null {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (!clerkUserId || current?.clerkUserId !== clerkUserId) return null;
  return current.profile;
}

export function publishClerkProfile(
  clerkUserId: string,
  profile: ProductionUserProfile,
): number {
  revision += 1;
  entry = { clerkUserId, profile, revision };
  emit();
  return revision;
}

/**
 * A profile read that started before a confirmed save must not replace that save.
 * Returns false when a newer profile, or an identity change, already won.
 */
export function publishClerkProfileIfCurrent(
  clerkUserId: string,
  profile: ProductionUserProfile,
  revisionAtStart: number,
): boolean {
  if (!clerkUserId || revision !== revisionAtStart) return false;
  publishClerkProfile(clerkUserId, profile);
  return true;
}

export function clearClerkProfileCache(): void {
  revision += 1;
  entry = null;
  emit();
}
