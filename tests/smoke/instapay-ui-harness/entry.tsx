import { createRoot } from 'react-dom/client';
import { InstapayCard } from '../../../apps/web/src/app/checkout/success/InstapayCard';

createRoot(document.getElementById('root')!).render(
  <InstapayCard orderId="0443fd79-1dc7-43e1-b8a1-461b36cb5f1d" />
);
