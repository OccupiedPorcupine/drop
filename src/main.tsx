import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import './index.css'
import { preventFileNavigation } from './ui/fileDrop.ts'

const root = document.getElementById('root')
if (!root) throw new Error('missing #root')

preventFileNavigation()

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
