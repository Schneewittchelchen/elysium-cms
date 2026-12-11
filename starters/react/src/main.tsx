import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { trackVisits } from './elysium/core';
import { elysiumConfig } from './elysium/config';
import { ElysiumPageProvider } from './elysium/page';
import App from './App';
import Page from './pages/Page';
import './assets/main.css';

// Besucherstatistik ohne Cookies (Statistiken im Backend) – einmal beim Start; in der Vorschau des Backends bleibt sie aus
trackVisits(elysiumConfig);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ElysiumPageProvider>
        <Routes>
          <Route element={<App />}>
            {/* Jede Adresse ist eine Seite aus dem CMS */}
            <Route path="*" element={<Page />} />
          </Route>
        </Routes>
      </ElysiumPageProvider>
    </BrowserRouter>
  </StrictMode>,
);
