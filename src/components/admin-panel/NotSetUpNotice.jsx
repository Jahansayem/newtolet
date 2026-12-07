'use client'

import React from 'react'
import { useAdminPermissions } from '../../contexts/AdminAccessContext'
import { PERMISSIONS } from '../../lib/adminPermissions'
import InlineAlert from '../ui/InlineAlert'

/**
 * Shown when a section's database tables are not on the server yet. Staff are told
 * who to tell; only an admin who can change settings (the owner) sees which
 * migration file is missing, because nobody else can act on it.
 */
export default function NotSetUpNotice({ what = 'This part of the panel', migration = null }) {
  const { hasPermission } = useAdminPermissions()
  const canFix = hasPermission(PERMISSIONS.SETTINGS_MANAGE)
  return (
    <InlineAlert variant="warning" title={`${what} isn't set up on the server yet`}>
      {canFix && migration ? (
        <>
          Apply <span className="font-mono text-caption">{migration}</span> to the database, then refresh.
        </>
      ) : (
        'Nothing is wrong on your side. Tell the owner, then come back and refresh.'
      )}
    </InlineAlert>
  )
}
