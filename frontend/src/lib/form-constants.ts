export const INDUSTRY_OPTIONS: readonly string[] = [
  'Food Delivery',
  'Digital Payments & Fintech',
  'Banking & Credit Cards',
  'E-commerce & Retail',
  'Automobile & Mobility',
  'Cloud & GPU Infrastructure',
  'AI Security & Governance',
  'Biotech & Healthcare',
  'Enterprise Software & SaaS',
  'Logistics & Supply Chain',
  'Telecommunications',
  'Media & Advertising',
  'Energy & CleanTech',
  'Other',
];

/**
 * Ensures an existing custom industry value remains selectable when editing
 * an already-created company or AI agent profile.
 */
export function getIndustryOptionsWithCurrent(current?: string | null): string[] {
  const trimmed = current?.trim();
  if (!trimmed || INDUSTRY_OPTIONS.includes(trimmed)) {
    return [...INDUSTRY_OPTIONS];
  }
  return [trimmed, ...INDUSTRY_OPTIONS];
}
