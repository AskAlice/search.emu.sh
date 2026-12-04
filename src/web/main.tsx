import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'virtual:uno.css'
import './index.css'
import App from './App'
import BangsPage from './BangsPage'

const page = window.location.pathname === '/bangs' || window.location.pathname === '/bangs/'
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {page ? <BangsPage /> : <App />}
  </StrictMode>,
)
