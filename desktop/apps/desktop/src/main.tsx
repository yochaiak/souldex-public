import {createRoot} from 'react-dom/client'
import './styles.css'
import {Chat} from './chat/Chat'
import {ProjectContext} from './chat/ProjectContext'

createRoot(document.getElementById('root')!).render(
  <Chat tools={(controller,locale)=><ProjectContext controller={controller} locale={locale}/>}/>
)
