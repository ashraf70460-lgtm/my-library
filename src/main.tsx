import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { setupPwa } from './components/Install';
import { preloadRecords } from './store';

setupPwa();
preloadRecords();

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

// The app opens from the copy saved on the device. If that copy is older than the server's and a page's code
// is no longer there, load the newest version once (the background update has already saved it).
window.addEventListener('vite:preloadError', (e) => {
  if (sessionStorage.getItem('ml-reloaded-for-update')) return;
  sessionStorage.setItem('ml-reloaded-for-update', '1');
  e.preventDefault();
  location.reload();
});
window.addEventListener('load', () => setTimeout(() => sessionStorage.removeItem('ml-reloaded-for-update'), 15000));
