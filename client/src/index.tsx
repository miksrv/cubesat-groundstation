import React from 'react'
import ReactDOM from 'react-dom/client'

import App from './App'

// The kit's tokens and component styles come first, so that ours win a tie.
import 'simple-react-ui-kit/theme.css'
import 'simple-react-ui-kit/styles.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>
)
