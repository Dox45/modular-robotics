import React from 'react';
import ReactDOM from 'react-dom/client';
import { PhoneControllerView } from './interface/views/PhoneControllerView';
import './index.css';

const params = new URLSearchParams(window.location.search);
const roomId = params.get('room') || params.get('phone') || 'live';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PhoneControllerView roomId={roomId} />
  </React.StrictMode>,
);

