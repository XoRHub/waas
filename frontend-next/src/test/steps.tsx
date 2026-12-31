import { useSearchParams } from 'react-router';

/**
 * A stepped form only offers again the steps already passed. Tests reach
 * any of them by its address, as a reload would: one button per step,
 * under the name given for it.
 */
export function StepButtons({ names }: { names: Record<string, string> }) {
  const [, setParams] = useSearchParams();
  return Object.entries(names).map(([name, step]) => (
    <button key={name} type="button" onClick={() => setParams({ step })}>
      {name}
    </button>
  ));
}
