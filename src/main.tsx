import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource-variable/inter/index.css'
import '@fontsource-variable/jetbrains-mono/index.css'
import './styles/app.css'
import App from './App'

// Inline favicon (no remote asset, and avoids a missing /favicon.ico request in the browser preview).
const favicon = document.createElement('link')
favicon.rel = 'icon'
favicon.type = 'image/svg+xml'
favicon.href = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2563EB"/><path d="M13 24c0-2.8 2.2-5 5-5h7.6c1.4 0 2.7.6 3.6 1.7l1.5 1.8c.6.7 1.5 1.1 2.4 1.1h12.9c2.8 0 5 2.2 5 5v14c0 2.8-2.2 5-5 5H18c-2.8 0-5-2.2-5-5V24z" fill="#fff"/><rect x="36" y="28" width="15" height="23" rx="4" fill="#1D4ED8" stroke="#fff" stroke-width="2"/><rect x="39.5" y="32" width="8" height="11" rx="1.6" fill="#BFDBFE"/></svg>',
)}`
document.head.appendChild(favicon)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
