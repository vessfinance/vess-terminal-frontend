import { lazy, Suspense, useEffect, useState } from 'react';
import { onOrdersChange, trackedOrders } from '../../lockstep/lib/orderDock';

const OrderDock = lazy(() => import('../../lockstep-host').then((m) => ({ default: m.OrderDock })));

// Orders keep working after their window closes, so they stay visible on every page.
export default function Orders() {
  const [active, setActive] = useState(() => trackedOrders().length > 0);
  useEffect(() => onOrdersChange(() => setActive(trackedOrders().length > 0)), []);
  return active ? (
    <div className="ls">
      <Suspense fallback={null}>
        <OrderDock />
      </Suspense>
    </div>
  ) : null;
}
