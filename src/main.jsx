import './terminal/theme.js';
import './components/numbers.js';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles/terminal.css';
import './styles/calm.css';
import './styles/desk.css';

// Tools that only live on this computer: src/local is not in the repository. A broken one never keeps the app from starting.
if (import.meta.env.DEV)
  for (const load of Object.values(import.meta.glob('./local/*.jsx'))) await load().catch(console.error);
createRoot(document.getElementById('root')).render(<App />);
