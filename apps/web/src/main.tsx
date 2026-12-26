import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import App from './App';
import './index.css';
import { LONG_ENGLISH, setLanguage } from './lib/i18n';

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// `npm run dev:long-text` sets the mode. Choosing a language comes with #573.
const language = import.meta.env.MODE === 'long-text' ? LONG_ENGLISH : 'en';

// Rendering waits for the language, so the page never changes language in view.
// If it cannot be downloaded, the app starts in English.
setLanguage(language).then(render, render);
