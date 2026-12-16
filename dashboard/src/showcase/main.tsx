import React from 'react';
import { createRoot } from 'react-dom/client';
import { Showcase } from './Showcase';

createRoot(document.getElementById('root')!).render(<Showcase mode="hosted" />);
