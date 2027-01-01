import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '../styles/tokens.css';
import '../index.css';
import { Finished } from '../studio/AccountSheet';
import { accountsBuilt, outcomeOf } from '../studio/account';
import { showPrefs } from '../studio/prefs';
import Studio from '../studio/Studio';
import { examples } from './localExample';

// A sign-in comes back in its own tab, which says how it went and leaves the edit where it is.
const signedIn = accountsBuilt ? outcomeOf(location.search) : null;
showPrefs();
createRoot(document.getElementById('root')!).render(accountsBuilt && signedIn ? <Finished outcome={signedIn} /> : <BrowserRouter useTransitions={false}><Studio examples={examples} /></BrowserRouter>);
// Every edit needs the video code, so it loads once the page is quiet. The first clip opens sooner,
// and a tab left open over an update already has it.
window.setTimeout(() => void import('mediabunny').catch(() => {}), 2000);
