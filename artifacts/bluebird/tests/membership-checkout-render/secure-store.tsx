// SecureStore for the checkout render harness. A scenario can seed a saved,
// unpaid activation attempt so foreground returns re-read payment state.
declare global {
  interface Window { __seedAttempt?: { targetTier: 'base' | 'plus'; operation: 'purchase' | 'upgrade' } }
}
const store = new Map<string, string>();
if (window.__seedAttempt) {
  store.set('bb.membership.activationAttempt.v1', JSON.stringify({
    clerkUserId: 'user_render_loop_test',
    attemptId: '00000000-0000-4000-8000-000000000000',
    targetTier: window.__seedAttempt.targetTier,
    operation: window.__seedAttempt.operation,
    status: 'created',
  }));
}
export async function setItemAsync(key: string, value: string) { store.set(key, value); }
export async function getItemAsync(key: string) { return store.has(key) ? store.get(key)! : null; }
export async function deleteItemAsync(key: string) { store.delete(key); }
