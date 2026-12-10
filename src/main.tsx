import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then((reg) => {
        void reg.update();
      })
      .catch(() => {
        // Service worker registration skipped in unsupported environments
      });
  });
}

createRoot(document.getElementById('root')!).render(<App />);
