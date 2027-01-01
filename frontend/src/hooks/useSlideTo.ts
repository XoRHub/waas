import { useNavigate, type NavigateOptions, type To } from 'react-router';
import { canMorph } from '@/lib/openWorkspace';

/** What SlideLink does, for what is no link: navigates with a view transition
 * where the browser and the user allow one. */
export function useSlideTo() {
  const navigate = useNavigate();
  return (to: To, options?: NavigateOptions) =>
    void navigate(to, { viewTransition: canMorph(), ...options });
}
