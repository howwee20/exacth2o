import React from 'react';
import ReactDOM from 'react-dom/client';
import { DemoEntry } from '../demo-preview/DemoEntry';
import '../research-portal/src/styles.css';
import './demo.css';
import '../research-portal/src/settingsChrome.css';

document.documentElement.dataset.portalMode = "demo";
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><DemoEntry/></React.StrictMode>);
