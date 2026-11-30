'use client';

import type { ReactNode } from 'react';
import { useTemplateComponents } from '../hooks/useTemplateComponents';
import BaseEmptyState from '../templates/base/EmptyState';
import type { EmptyStateProps } from '../templates/types';

/**
 * The store's own pack `EmptyState` (brief B4.2), resolved the way every other template component
 * is. Until the pack has loaded (or when it ships none) the base one renders, so an empty list is
 * never a bare string. Every storefront list with nothing to show goes through this.
 */
export function PackEmptyState(props: EmptyStateProps): ReactNode {
  const { components: T } = useTemplateComponents();
  const Empty = T?.EmptyState ?? BaseEmptyState;
  return <Empty {...props} />;
}
