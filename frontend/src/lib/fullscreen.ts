/**
 * Toggles the Fullscreen API on the whole page, not a pane: the session
 * menu lives outside the desktop surface and must stay reachable in full
 * screen. Shared by the session menu and the embedded KasmVNC control bar.
 */
export function toggleFullscreen(): Promise<void> {
  return (
    document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen()
  ).catch(() => {});
}
