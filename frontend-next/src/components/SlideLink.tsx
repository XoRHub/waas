import { Link, type LinkProps } from 'react-router';
import { canMorph } from '@/lib/openWorkspace';

/** A link to a page the current one slides to (useSlide). */
export const SlideLink = (props: LinkProps) => <Link viewTransition={canMorph()} {...props} />;
