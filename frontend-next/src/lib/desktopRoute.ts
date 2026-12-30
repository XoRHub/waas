/**
 * Where wwt serves a session route of a desktop's own pages (kasmvncPath,
 * selkiesPath): the route as is on the portal's hostname, its absolute
 * URL when the platform keeps those pages on a hostname of their own
 * (`host`, ConnectResult.desktopsHost). That hostname is on the portal's
 * site, behind the same ingress: the portal's scheme and port.
 */
export function desktopRoute(path: string, host?: string): string {
  if (!host) return path;
  const { protocol, port } = window.location;
  return `${protocol}//${host}${port && `:${port}`}/${path}`;
}

/** The URL of a session route: desktopRoute's, or a path of this origin. */
export const routeURL = (route: string) => (route.includes('://') ? route : `/${route}`);
