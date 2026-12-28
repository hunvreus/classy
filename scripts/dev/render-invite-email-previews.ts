import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { buildOtpEmailMessage } from '@/server/email/service'
import { buildInviteEmailMessage } from '@/server/invites/email'

async function main() {
  const outDir = path.resolve('.tmp/email-previews')
  await mkdir(outDir, { recursive: true })

  const workspace = await buildInviteEmailMessage({
    to: 'invitee@example.com',
    url: 'http://localhost:3000/rotsu',
    invitedByName: 'Ronan Berder',
    workspaceName: 'Rotsu',
    kind: 'workspace',
    accessLevel: 'admin',
  })

  const share = await buildInviteEmailMessage({
    to: 'invitee@example.com',
    url: 'http://localhost:3000/rotsu/notes/share-preview',
    invitedByName: 'Ronan Berder',
    workspaceName: 'Rotsu',
    kind: 'resource',
    resourceType: 'note',
    resourceName: 'Quarterly Plan',
    accessLevel: 'edit',
  })

  const otp = await buildOtpEmailMessage(
    'invitee@example.com',
    '123456',
  )

  const workspacePath = path.join(outDir, 'workspace-invite.html')
  const sharePath = path.join(outDir, 'share-invite.html')
  const otpPath = path.join(outDir, 'otp.html')
  await writeFile(workspacePath, workspace.html, 'utf8')
  await writeFile(sharePath, share.html, 'utf8')
  await writeFile(otpPath, otp.html, 'utf8')

  console.log(`Wrote:\n- ${workspacePath}\n- ${sharePath}\n- ${otpPath}`)
}

void main()
