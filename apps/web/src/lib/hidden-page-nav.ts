import type { NavItem } from '../templates/types';

/**
 * The main menu without the About link while the page is hidden (3413): the API puts `about` in `disabledCmsSlugs`
 * when the merchant turned the page off OR never wrote it (no About page text and no store description, only the
 * platform's one default sentence). A menu link to it would lead to «page unavailable» or to that one sentence.
 * Only the store's own top-level `/about` goes; a custom `/pages/about` stays.
 */
export function withoutHiddenAbout(
  navigation: NavItem[],
  aboutHref: string,
  disabledCmsSlugs: string[] | null | undefined
): NavItem[] {
  if (!disabledCmsSlugs?.includes('about')) return navigation;
  const bare = (href: string) => href.split(/[?#]/)[0].replace(/\/+$/, '');
  return navigation.filter(n => bare(n.href) !== bare(aboutHref));
}
