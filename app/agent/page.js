'use client'

import { Suspense } from 'react'
import AgentPortalApp from '../../src/components/agent-portal/AgentPortalApp.jsx'

export default function AgentPortalPage() {
  return (
    <Suspense fallback={null}>
      <AgentPortalApp />
    </Suspense>
  )
}
