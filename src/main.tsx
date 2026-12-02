import React from 'react';
import { createRoot } from 'react-dom/client';
import { Playground } from './ui/Playground';
import './ui/styles.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><Playground /></React.StrictMode>);
