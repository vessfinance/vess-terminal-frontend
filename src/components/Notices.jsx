import { useSyncExternalStore } from 'react';
import { statusStore } from '../terminal/stores.js';
export default function Notices() {
  const notice = useSyncExternalStore(statusStore.subscribe, statusStore.get);
  return (
    <div id="sourceStatus" className="fine lv-risky" role="status" hidden={!notice}>
      {notice}
    </div>
  );
}
