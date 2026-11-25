import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import EmulatorBadge from './components/common/EmulatorBadge';
import { AuthProvider } from './context/AuthContext';
import { isEmulatorMode } from './firebase/emulator';
import './index.css';

if (isEmulatorMode()) document.title = `[EMULATOR] ${document.title}`;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
    <EmulatorBadge />
  </React.StrictMode>
);
