/**
 * Presentation rules for the AI Concierge screen. Pure functions so access,
 * composer, scrolling and support-link decisions are testable without React
 * Native. Server data is never rewritten here; AI replies are shown as sent.
 */

import { AI_CONCIERGE_MAX_BODY_LENGTH, type AiConciergeFailure } from './aiConcierge';

export type MemberFeatureAccess = 'allowed' | 'loading' | 'membership_required' | 'error';

/**
 * Which Concierge experience to render.
 *  - demo:   scripted on-device chat (full-app demo only)
 *  - legacy: pre-Clerk local API chat (unchanged)
 *  - disabled: production integration flag is off
 *  - signed-out / loading / membership_required / membership_error: gates
 *  - chat: live Production Concierge for an active member
 */
export type ConciergeAccess =
  | 'demo'
  | 'legacy'
  | 'disabled'
  | 'signed-out'
  | 'loading'
  | 'membership_required'
  | 'membership_error'
  | 'chat';

export function presentConciergeAccess(input: {
  authMode: string | null | undefined;
  demoMode: boolean;
  integrationEnabled: boolean;
  /** Clerk session loaded and signed in. */
  signedIn: boolean;
  /** Clerk session has finished loading. */
  sessionLoaded: boolean;
  /** From the shared Membership Entitlement context. */
  memberAccess: MemberFeatureAccess;
}): ConciergeAccess {
  if (input.demoMode) return 'demo';
  if (input.authMode !== 'clerk') return 'legacy';
  if (!input.integrationEnabled) return 'disabled';
  if (!input.sessionLoaded) return 'loading';
  if (!input.signedIn) return 'signed-out';
  switch (input.memberAccess) {
    case 'allowed':
      return 'chat';
    case 'loading':
      return 'loading';
    case 'error':
      return 'membership_error';
    default:
      return 'membership_required';
  }
}

/**
 * Entry points (Discover button, Profile row) appear only where the
 * Concierge can actually be used: demo mode, or an active member with the
 * production integration enabled. Inactive members who open the route
 * directly still see the membership screen.
 */
export function conciergeEntryVisible(input: {
  demoMode: boolean;
  integrationEnabled: boolean;
  memberAccess: MemberFeatureAccess;
}): boolean {
  if (input.demoMode) return true;
  return input.integrationEnabled && input.memberAccess === 'allowed';
}

/** The header's live-availability subtitle is shown only for a usable chat. */
export function conciergeShowsAvailability(access: ConciergeAccess): boolean {
  return access === 'chat' || access === 'demo' || access === 'legacy';
}

/** Characters left before the warning threshold appears. */
export const AI_CONCIERGE_COMPOSER_WARN_REMAINING = 200;

export type ConciergeComposerState = {
  length: number;
  remaining: number;
  /** "3,850 / 4,000" once the draft is close to the limit; otherwise null. */
  counter: string | null;
  overLimit: boolean;
  canSend: boolean;
};

const formatCount = (value: number) => value.toLocaleString('en-US');

/**
 * Composer rules. Typing stays enabled while a reply is pending; only
 * submitting is blocked until the in-flight message settles.
 */
export function presentConciergeComposer(input: { draft: string; sending: boolean }): ConciergeComposerState {
  const length = Array.from(input.draft).length;
  const remaining = AI_CONCIERGE_MAX_BODY_LENGTH - length;
  const overLimit = remaining < 0;
  const counter = remaining <= AI_CONCIERGE_COMPOSER_WARN_REMAINING
    ? `${formatCount(length)} / ${formatCount(AI_CONCIERGE_MAX_BODY_LENGTH)}`
    : null;
  return {
    length,
    remaining,
    counter,
    overLimit,
    canSend: !input.sending && !overLimit && input.draft.trim().length > 0 && !input.draft.includes('\u0000'),
  };
}

/** Distance from the bottom (pt) still treated as "reading the latest". */
export const CONCIERGE_NEAR_BOTTOM_PT = 120;

export function isNearBottom(input: { contentHeight: number; layoutHeight: number; offsetY: number }): boolean {
  return input.contentHeight - (input.offsetY + input.layoutHeight) <= CONCIERGE_NEAR_BOTTOM_PT;
}

/** Space (pt) kept below the suggestion chips, above the composer. */
export const CONCIERGE_LIST_BOTTOM_SPACING = 12;

/**
 * Bottom scroll offset from the list's measured content height (which
 * includes the footer chips and bottom padding) and its measured viewport.
 */
export function conciergeBottomOffset(input: { contentHeight: number; viewportHeight: number }): number {
  return Math.max(0, input.contentHeight - input.viewportHeight);
}

/** How the message list changed between two renders. */
export type ConciergeListChange = 'none' | 'initial' | 'prepend' | 'append' | 'reply';

/**
 * Classifies a message-list update by its first and last row keys:
 * 'prepend' (older history: keep position), 'reply' (a new assistant message
 * at the end), 'append' (anything else new at the end), 'initial' (first
 * non-empty load).
 */
export function classifyConciergeListChange(input: {
  previousFirstKey: string | null;
  previousLastKey: string | null;
  firstKey: string | null;
  lastKey: string | null;
  lastIsNewAssistantReply: boolean;
}): ConciergeListChange {
  if (input.lastKey === null) return 'none';
  if (input.previousLastKey === null) return 'initial';
  if (input.lastKey === input.previousLastKey) {
    return input.firstKey !== input.previousFirstKey ? 'prepend' : 'none';
  }
  return input.lastIsNewAssistantReply ? 'reply' : 'append';
}

/**
 * Where to scroll when a reply arrives while following the conversation:
 * the end if the question and reply fit; otherwise the question's top, so a
 * long reply is read from its start instead of its last line.
 */
export function conciergeReplyScrollTarget(input: {
  questionY: number;
  replyBottom: number;
  contentHeight: number;
  viewportHeight: number;
  topGap?: number;
}): { kind: 'end' } | { kind: 'offset'; offset: number } {
  const contentHeight = Math.max(input.contentHeight, input.replyBottom);
  const maxOffset = Math.max(0, contentHeight - input.viewportHeight);
  const offset = Math.max(0, input.questionY - (input.topGap ?? 8));
  return offset >= maxOffset ? { kind: 'end' } : { kind: 'offset', offset };
}

/**
 * Support link for an assistant message that needs support. A fresh send
 * carries the server's verified URL. History pages do not include it, so the
 * existing verified Bluebird contact page is used instead.
 */
export function conciergeSupportUrlFor(input: {
  role: string;
  status: string | null;
  sendSupportUrl: string | null;
  verifiedFallbackUrl: string | null;
}): string | null {
  if (input.role !== 'assistant' || input.status !== 'needs_support') return null;
  return input.sendSupportUrl ?? input.verifiedFallbackUrl;
}

/** Failures that a retry can't fix; the screen offers a different action. */
export function conciergeFailureAction(code: AiConciergeFailure | null): 'retry' | 'membership' | 'sign-in' | 'none' {
  if (code === null || code === 'cancelled') return 'none';
  if (code === 'membership_required') return 'membership';
  if (code === 'unauthorized' || code === 'token') return 'sign-in';
  if (code === 'configuration') return 'none';
  return 'retry';
}
