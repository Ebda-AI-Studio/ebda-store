/**
 * The main menu without the About link while the page is hidden (3413) now lives in packages/shared (storefront-nav), the ONE
 * definition the storefront menu, both footers and the visual editor's footer seed all use. Re-exported so the tests keep their path.
 */
export { withoutHiddenAbout } from '@ebda/shared';
