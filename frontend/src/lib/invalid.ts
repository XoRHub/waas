const FIELDS = 'input:invalid, select:invalid, textarea:invalid';

/** Whether a refused field is the first of its step or form: the one the
 * browser reports, so the only one worth bringing in sight. */
export const isFirstInvalid = (field: Element) =>
  (field.closest('[data-step], form')?.querySelector(FIELDS) ?? field) === field;
