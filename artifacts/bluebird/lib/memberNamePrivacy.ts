/**
 * Member name privacy.
 *
 * Another member's full name is shown only while the viewer and that member
 * have a connection the server reports as accepted. Before that (no
 * relationship, a pending incoming or outgoing request, a declined request)
 * and after it ends (removed, blocked), only initials are shown, for example
 * "S. J." for Sarah Johnson.
 *
 * Callers pass the authoritative relationship they already have from the
 * server (or the device-local demo store). Sending a request never counts as
 * accepted. The current member's own profile does not use this helper.
 */

export type MemberNameParts = {
  firstName?: string | null;
  lastName?: string | null;
  /** A combined name such as "Sarah Johnson". */
  displayName?: string | null;
  /** Server-provided initials such as "SJ", used when no name is available. */
  initials?: string | null;
};

/** Default when neither a name nor initials are available. */
export const MEMBER_NAME_FALLBACK = 'Bluebird member';

/** Anything but whitespace and ASCII/typographic punctuation (no Unicode property escapes for Hermes). */
const NOT_A_LETTER = /[\s!-/:-@[-`{-~\u2018\u2019\u201C\u201D]/;
const isLetter = (character: string) => !NOT_A_LETTER.test(character);

function clean(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function firstLetter(value: string): string | null {
  const letter = Array.from(value).find(isLetter);
  return letter ? letter.toLocaleUpperCase() : null;
}

/**
 * Accepted is the only relationship that reveals a full name. Accepts the
 * production status ("accepted") and the presentation states that mean the
 * same thing ("connected").
 */
export function isAcceptedConnection(status: string | null | undefined): boolean {
  return status === 'accepted' || status === 'connected';
}

/** "Sarah" + "Johnson" → "S. J."; "Sarah Johnson" → "S. J."; "SJ" → "S. J.". */
export function formatMemberInitials(parts: MemberNameParts): string | null {
  const first = clean(parts.firstName);
  const last = clean(parts.lastName);
  let letters: (string | null)[];
  if (first || last) {
    letters = [first ? firstLetter(first) : null, last ? firstLetter(last) : null];
  } else if (clean(parts.displayName)) {
    const words = clean(parts.displayName).split(' ');
    letters = [firstLetter(words[0]), words.length > 1 ? firstLetter(words[words.length - 1]) : null];
  } else {
    letters = Array.from(clean(parts.initials))
      .filter(isLetter)
      .slice(0, 2)
      .map((character) => character.toLocaleUpperCase());
  }
  const present = letters.filter((letter): letter is string => !!letter);
  return present.length > 0 ? present.map((letter) => `${letter}.`).join(' ') : null;
}

/** "Sarah Johnson" from first/last, else the display name. */
export function formatMemberFullName(parts: MemberNameParts): string | null {
  const full = [clean(parts.firstName), clean(parts.lastName)].filter(Boolean).join(' ');
  return full || clean(parts.displayName) || null;
}

/**
 * The name to show for another member. Full name only when
 * `connectionAccepted` is true; otherwise initials.
 */
export function presentMemberName(
  parts: MemberNameParts,
  options: { connectionAccepted: boolean; fallback?: string },
): string {
  if (options.connectionAccepted === true) {
    const full = formatMemberFullName(parts);
    if (full) return full;
  }
  return formatMemberInitials(parts) ?? options.fallback ?? MEMBER_NAME_FALLBACK;
}
