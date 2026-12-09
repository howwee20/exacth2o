import {createRoot} from 'react-dom/client';
import { DemoEntry } from '../demo-preview/DemoEntry';
import '../research-portal/src/styles.css';
import './preview.css';
import {startDemoBridge} from './demo-bridge';

// The Applications page embeds the portal demonstration.
document.documentElement.dataset.portalMode = "demo";
// It opens on a running experiment's graph; the demo account's Home is one click away.
const opening = new URLSearchParams(location.search);
if (!opening.has('experiment') && !opening.has('view')) {
  opening.set('experiment', 'experiment-1');
  history.replaceState(null, '', `${location.pathname}?${opening}`);
}
createRoot(document.getElementById('root')!).render(<DemoEntry/>);
startDemoBridge();
