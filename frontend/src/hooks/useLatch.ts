import { useState } from 'react';

/** Whether `condition` has been true since the component mounted: a form that
 * opened on it stays open, whatever the queries do next. */
export function useLatch(condition: boolean) {
  const [met, setMet] = useState(condition);
  if (condition && !met) setMet(true);
  return met || condition;
}
