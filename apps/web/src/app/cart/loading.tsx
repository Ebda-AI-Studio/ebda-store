import { ShopChrome } from '../../components';
import { CartSkeleton } from './CartSkeleton';

/**
 * Route-level fallback for /cart. It draws the same box `CartSkeleton` draws inside the page (one
 * placeholder, two callers), so the fallback, the hydration wait and the loaded cart all occupy the
 * same shape and nothing below the cart moves between them.
 */
export default function CartLoading() {
  return (
    <ShopChrome>
      <div className="mx-auto min-h-[70svh] w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        <div className="h-9 w-48 rounded bg-muted" />
        <CartSkeleton />
      </div>
    </ShopChrome>
  );
}
