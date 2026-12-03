/**
 * Window size classes, derived only from the live window size (points).
 * Layout decisions use these classes, never device model names.
 *
 *  - compact width: width <= 375        (e.g. iPhone SE, iPhone 13 mini)
 *  - short height:  height < 700        (e.g. iPhone SE)
 *  - wide:          width >= 600        any window wider than a phone column
 *
 * Example windows used in tests come from Xcode simulator device profiles
 * installed on the development machine (`xcrun simctl list devicetypes`),
 * including a resizable/foldable profile. They are samples, not targets.
 *
 * Window size can change while a screen is mounted (resizable or foldable
 * displays, multitasking). Read sizes through `useWindowDimensions()` (see
 * hooks/useResponsiveLayout.ts), never `Dimensions.get()` at module scope.
 */

export type WindowSize = { width: number; height: number };

/** Widths at or below this are compact phone widths. */
export const COMPACT_WIDTH_MAX = 375;
/** Heights below this leave little room under the keyboard. */
export const SHORT_HEIGHT_MAX = 700;
/** Widths at or above this are wider than a single phone column. */
export const WIDE_WIDTH_MIN = 600;
/**
 * Readable column for forms and single-column content on wide windows.
 * Wider than current standard iPhone portrait windows (the largest simulator
 * profile, iPhone 16 Pro Max, is 440pt), so it does not change their layout.
 */
export const READABLE_CONTENT_MAX_WIDTH = 560;
/** Centered dialogs and sheets stop growing past this width. */
export const DIALOG_MAX_WIDTH = 480;

export type ResponsiveLayout = {
  width: number;
  height: number;
  compactWidth: boolean;
  shortHeight: boolean;
  wide: boolean;
  /** Max width for a readable single column; `undefined` when not needed. */
  contentMaxWidth: number | undefined;
};

function finite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function classifyWindow(size: WindowSize): ResponsiveLayout {
  const width = finite(size.width);
  const height = finite(size.height);
  const wide = width >= WIDE_WIDTH_MIN;
  return {
    width,
    height,
    compactWidth: width > 0 && width <= COMPACT_WIDTH_MAX,
    shortHeight: height > 0 && height < SHORT_HEIGHT_MAX,
    wide,
    contentMaxWidth: wide ? READABLE_CONTENT_MAX_WIDTH : undefined,
  };
}

/**
 * Hero height for the welcome tour photo slides. Short windows give the hero
 * less of the screen so the slide copy and the footer CTA both stay visible.
 */
export function welcomeTourHeroHeight(size: WindowSize): number {
  const { height, shortHeight, wide } = classifyWindow(size);
  const ratio = shortHeight ? 0.42 : wide ? 0.48 : 0.55;
  return Math.round(height * ratio);
}

/**
 * Tallest the sticky bottom action bar on Flight Details may grow before its
 * own content scrolls. Large accessibility text can make the queue card and
 * actions taller than half a small screen; capping the bar keeps the flight
 * details visible while every action stays reachable by scrolling the bar.
 */
export function stickyActionBarMaxHeight(size: WindowSize): number {
  const { height, shortHeight } = classifyWindow(size);
  if (height <= 0) return 320;
  return Math.max(160, Math.round(height * (shortHeight ? 0.45 : 0.4)));
}

/**
 * Inline list that shows the first `limit` items and a "Show all" control
 * instead of a fixed-height nested scroll box. Items matching `keep` (for
 * example the current member's own row) always stay visible.
 */
export function collapseList<T>(
  items: readonly T[],
  options: { limit: number; expanded: boolean; keep?: (item: T) => boolean },
): { visible: T[]; hiddenCount: number } {
  const limit = Math.max(1, Math.floor(options.limit));
  if (options.expanded || items.length <= limit) {
    return { visible: [...items], hiddenCount: 0 };
  }
  const visible = items.filter((item, index) => index < limit || options.keep?.(item) === true);
  return { visible, hiddenCount: items.length - visible.length };
}
