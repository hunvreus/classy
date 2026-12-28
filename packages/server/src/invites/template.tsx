import { ActionEmailTemplate } from '@/server/email/action-template'

type InviteEmailTemplateProps = {
  preview: string
  headline: string
  body: string
  cta: string
  inviteUrl: string
  to: string
}

export function InviteEmailTemplate({
  preview,
  headline,
  body,
  cta,
  inviteUrl,
  to,
}: InviteEmailTemplateProps) {
  return (
    <ActionEmailTemplate
      actionLabel={cta}
      actionUrl={inviteUrl}
      body={body}
      headline={headline}
      preview={preview}
      to={to}
    />
  )
}
