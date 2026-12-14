'use client';

import { useEffect, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '@ebda/ui';

/**
 * The shared Modal, mounted directly under <body>. The order action bar is `sticky` with a blurred background, and both make it
 * the containing block of anything `position: fixed` inside it, so a dialog opened from a button in that bar was laid out inside
 * the bar (cut off at the bottom of the screen, its buttons out of reach). The three order dialogs that are opened from the bar
 * (partial refund, refund through the provider, InstaPay refund) use this one.
 */
export function PortalModal(props: ComponentProps<typeof Modal>) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? createPortal(<Modal {...props} />, document.body) : null;
}
