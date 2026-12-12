import type { ReactNode } from 'react';

/**
 * The box a 3D viewer opens in when its host has no height of its own.
 *
 * The viewer fills its parent (`h-full w-full`, canvas absolutely positioned inside), so a parent whose height comes from
 * its CONTENT collapses it to 0 px: the Dahab PDP slot holds only a button and a spacer, and opening the viewer there gave a
 * 460x0 canvas (the viewer was "on" and invisible). The default PDP gallery frame and the quick-view sheet already carry an
 * aspect ratio; any other host wraps the viewer in this. 4:5 portrait matches the gallery's own default.
 */
export function Model3dViewport({ children }: { children: ReactNode }) {
  return (
    <div
      data-part="model3d-viewport"
      className="relative aspect-[4/5] w-full overflow-hidden rounded-[var(--radius)] bg-muted/30"
    >
      {children}
    </div>
  );
}
