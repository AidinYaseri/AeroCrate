import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/mukta/400.css';
import '@fontsource/mukta/500.css';
import '@fontsource/mukta/600.css';
import '@fontsource/mukta/700.css';
import '@fontsource-variable/saira/wdth.css';
import '@fontsource/unifrakturmaguntia/latin-400.css';
import './styles.css';
import './flow.css';
import './theme-dark-aero.css';
import { App } from './App';
import { AppProvider } from './state';
import { desktop } from './desktop';

// Desktop app: the app's bar replaces the Windows title bar
if (desktop) document.documentElement.classList.add('is-desktop');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);
