import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { NutritionView } from './NutritionView';
import '../styles.css';
import './nutricio.css';

function NutricioApp() {
  return (
    <div className="app">
      <header className="top">
        <h1>KinetiX Nutrició</h1>
      </header>
      <NutritionView />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <NutricioApp />
  </StrictMode>
);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
