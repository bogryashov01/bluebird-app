/**
 * Customer-facing aircraft names.
 *
 * The API data is never changed: flights keep their original
 * aircraftTypeName / aircraftType / aircraftTypeCode, and photo or placeholder
 * selection keeps using those raw values. Only the text shown to members goes
 * through this module.
 *
 * Public display aliases (mobile app only):
 *   Learjet 60 (type code LJ60) → "Midsize", with the type code hidden.
 * Every other aircraft is shown exactly as the API sends it.
 */

export type AircraftFields = {
  aircraftTypeName?: string | null;
  aircraftType?: string | null;
  aircraftTypeCode?: string | null;
};

export type AircraftPresentation = {
  /** Name to show, or null when the flight has no aircraft data. */
  name: string | null;
  /** Type code to show, or null when hidden or missing. */
  code: string | null;
};

type DisplayAlias = {
  label: string;
  /** Matches a model name, compared after trimming and collapsing spaces. */
  names: RegExp;
  /** Matches a type code. */
  codes: RegExp;
};

const DISPLAY_ALIASES: readonly DisplayAlias[] = [
  {
    label: 'Midsize',
    // "Learjet 60", "Learjet-60", "LEARJET 60". Not 60XR, 45, 75, etc.
    names: /^learjet[\s-]*60$/i,
    // "LJ60", "LJ-60", "lj 60".
    codes: /^lj[\s-]*60$/i,
  },
];

/** Trimmed text as sent; other aircraft names are never rewritten. */
function trimmed(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Comparison form only: trimmed with runs of whitespace collapsed. */
function clean(value: string | null | undefined): string {
  return trimmed(value).replace(/\s+/g, ' ');
}

function aliasFor(values: readonly (string | null | undefined)[]): DisplayAlias | null {
  for (const raw of values) {
    const value = clean(raw);
    if (!value) continue;
    const alias = DISPLAY_ALIASES.find((entry) => entry.names.test(value) || entry.codes.test(value));
    if (alias) return alias;
  }
  return null;
}

/**
 * Name and code for a flight's aircraft. Identifies an aliased aircraft by its
 * model name or its type code.
 */
export function presentAircraft(fields: AircraftFields | null | undefined): AircraftPresentation {
  const name = trimmed(fields?.aircraftTypeName) || trimmed(fields?.aircraftType);
  const code = trimmed(fields?.aircraftTypeCode);
  const alias = aliasFor([fields?.aircraftTypeName, fields?.aircraftType, fields?.aircraftTypeCode]);
  if (alias) return { name: alias.label, code: null };
  return { name: name || null, code: code || null };
}

/** Display name only; null when there is no aircraft data. */
export function presentAircraftName(fields: AircraftFields | null | undefined): string | null {
  return presentAircraft(fields).name;
}

/**
 * Display text for an aircraft value that already reached the UI as a single
 * string (route params, trip legs, demo entries). Idempotent: "Midsize" stays
 * "Midsize". Returns '' for missing values so string joins stay unchanged.
 */
export function presentAircraftLabel(value: string | null | undefined): string {
  const alias = aliasFor([value]);
  return alias ? alias.label : trimmed(value);
}
