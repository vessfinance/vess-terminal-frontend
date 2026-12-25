import { Modes } from '../../components/ui.jsx';

export default function CreditNav({ view }) {
  if (!['lend', 'borrow', 'pt', 'lev'].includes(view)) return null;
  return (
    <div id="creditNav">
      <Modes
        label="Credit"
        items={[
          ['#lend', 'Earn', view === 'lend'],
          ['#borrow', 'Borrow', view === 'borrow'],
          ['#pt', 'Multiply', view === 'pt' || view === 'lev'],
        ]}
      />
    </div>
  );
}
