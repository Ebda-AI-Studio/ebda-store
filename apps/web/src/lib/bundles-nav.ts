/**
 * The "Bundles" nav decisions now live in packages/shared (storefront-nav), the ONE definition the storefront menu, both footers and
 * the visual editor's footer seed all use. Re-exported here so the storefront's imports and tests keep their path.
 */
export { bundlesNavVisible, withBundlesNavEntry } from '@ebda/shared';
