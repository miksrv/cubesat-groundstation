import React from 'react'

import Dashboard from './components/Dashboard/Dashboard'
import FieldDashboard from './components/FieldDashboard/FieldDashboard'
import { getSource } from './features/telemetry/useSource'

import './styles/global.scss'

/** Two pages: beside the satellite, and out of its Wi-Fi's reach. */
const App: React.FC = () => (getSource().kind === 'radio' ? <FieldDashboard /> : <Dashboard />)

export default App
