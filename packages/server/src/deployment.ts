import type { Hono } from 'hono'
import type { SQL } from 'drizzle-orm'
import type { db } from '@/db'

/** @public Used by deployment plugins that implement checkCapacity. */
export type Capacity =
  | { type: 'file'; size: number; replace?: string }
  | { type: 'agent' | 'guest'; id?: string }
  | { type: 'member'; accepting?: boolean }

export type CapacityReader = Pick<typeof db, 'select'>

export type DeploymentServer = {
  register?: (app: Hono) => void
  start?: () => void
  scheduled?: (time: Date) => Promise<void>
  workspaceCreationLimit?: (userId: string) => { reached: SQL; message: string } | undefined
  beforeWorkspaceDelete?: (workspaceId: string, tx: Pick<typeof db, 'select' | 'delete'>) => Promise<void>
  checkCapacity?: (reader: CapacityReader, workspaceId: string, request: Capacity) => Promise<void>
  historySince?: (workspaceId: string) => Promise<string | undefined>
}

export const deployment: DeploymentServer = {}
