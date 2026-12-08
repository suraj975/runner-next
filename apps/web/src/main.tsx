import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { oneAddress } from './lib/address';
import './index.css';

// Only the built board: npm start serves it on 127.0.0.1, while the dev server may listen on localhost alone.
const moved = import.meta.env.PROD ? oneAddress(window.location.href) : null;
if (moved) window.location.replace(moved);
else createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
