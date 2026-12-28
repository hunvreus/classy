import { createRoot } from 'react-dom/client'
import { Hosts } from './hosts'
import './style.css'
import './theme'

createRoot(document.getElementById('root')!).render(<Hosts />)
