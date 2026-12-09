/**
 * The 50 US states and the District of Columbia with their official USPS
 * abbreviations. This only translates between names and abbreviations: which
 * state an airport is in always comes from the airport reference's `state`
 * field, never from its code or city.
 */
export const US_STATES: readonly { code: string; name: string }[] = [
  { code: 'AL', name: 'Alabama' },
  { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' },
  { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' },
  { code: 'DE', name: 'Delaware' },
  { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' },
  { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' },
  { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' },
  { code: 'KS', name: 'Kansas' },
  { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' },
  { code: 'ME', name: 'Maine' },
  { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' },
  { code: 'MI', name: 'Michigan' },
  { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' },
  { code: 'MO', name: 'Missouri' },
  { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' },
  { code: 'NV', name: 'Nevada' },
  { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' },
  { code: 'NM', name: 'New Mexico' },
  { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' },
  { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' },
  { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' },
  { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' },
  { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' },
  { code: 'VA', name: 'Virginia' },
  { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' },
  { code: 'WI', name: 'Wisconsin' },
  { code: 'WY', name: 'Wyoming' },
];

const BY_CODE = new Map(US_STATES.map((state) => [state.code, state.code]));
const BY_NAME = new Map(US_STATES.map((state) => [normalizeStateText(state.name), state.code]));

/** Case-insensitive, trimmed, inner whitespace collapsed. */
function normalizeStateText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export type UsStateQuery = { code: string; form: 'name' | 'abbreviation' };

/** A search query that is exactly a US state name or official abbreviation. */
export function parseUsStateQuery(query: string): UsStateQuery | null {
  const text = normalizeStateText(query);
  if (!text) return null;
  const byName = BY_NAME.get(text);
  if (byName) return { code: byName, form: 'name' };
  if (/^[a-z]{2}$/.test(text)) {
    const byCode = BY_CODE.get(text.toUpperCase());
    if (byCode) return { code: byCode, form: 'abbreviation' };
  }
  return null;
}

const US_COUNTRY_NAMES = new Set(['united states', 'united states of america', 'us', 'usa']);

/**
 * The official abbreviation of the US state an airport record is in, from its
 * `state` field (Production sends either "Florida" or "FL"). Null outside the
 * United States, so a Canadian province code such as "ON" never counts.
 */
export function usStateOfAirport(airport: { state: string | null; country: string | null }): string | null {
  const country = airport.country ? normalizeStateText(airport.country) : '';
  if (!US_COUNTRY_NAMES.has(country) || !airport.state) return null;
  const state = normalizeStateText(airport.state);
  return BY_NAME.get(state) ?? BY_CODE.get(state.toUpperCase()) ?? null;
}
