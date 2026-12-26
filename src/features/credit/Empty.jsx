import { Skeleton } from '../../components/ui.jsx';

// Your list before anything is in it: still looking, or really nothing.
export default function Empty({ scanning, icon = false, children }) {
  return scanning ? (
    <Skeleton rows={1} icon={icon} label="Checking every network." />
  ) : (
    <p className="why">{children}</p>
  );
}
