import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App.tsx'
import './design-system/tokens.css'
import './index.css'
import { ThemeProvider } from './design-system/theme/ThemeProvider'
import { DensityProvider } from './design-system/density/DensityProvider'

const queryClient = new QueryClient()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider>
      <DensityProvider>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </DensityProvider>
    </ThemeProvider>
  </React.StrictMode>,
)
