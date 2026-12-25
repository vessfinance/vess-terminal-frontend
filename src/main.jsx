import './terminal/theme.js';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles/terminal.css';
import './styles/calm.css';
import './styles/desk.css';

createRoot(document.getElementById('root')).render(<App />);
