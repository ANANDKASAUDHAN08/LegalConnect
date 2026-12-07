/**
 * Escapes special regex characters in a string so it can be safely
 * used inside `new RegExp()` without causing ReDoS or syntax errors.
 *
 * Characters with `(`, `)`, `+`, `&`, etc. in practice area names
 * (e.g. "Bail Matters & Remand") would otherwise break or match wrong records.
 */
export function escapeRegex(str: string): string {
  return str.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
}

/**
 * Sanitizes user search text before passing to MongoDB `$text` so leading hyphens
 * (e.g. "e-commerce", "-bail") are never interpreted as boolean negation operators.
 */
export function sanitizeTextSearchQuery(str: string): string {
  return String(str || '')
    .replace(/(^|\s)-+/g, '$1')
    .replace(/-/g, ' ')
    .trim();
}