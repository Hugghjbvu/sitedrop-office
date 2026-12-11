import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then((reg) => {
        const checkUpdate = () => {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          void reg.update().catch(() => {
            // Ignore offline SW update check failures
          });
        };
        checkUpdate();
        window.addEventListener('online', checkUpdate);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkUpdate();
          }
        });
      })
      .catch(() => {
        // Service worker registration skipped in unsupported environments
      });
  });
}

createRoot(document.getElementById('root')!).render(<App />);
