import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Tailwind,
  Text,
} from '@react-email/components'

import { emailTheme } from '@/server/email/theme'

const FALLBACK_URL = 'http://localhost:3000'
const EMAIL_LOGO_PATH = '/assets/email-logo.png'

type ActionEmailTemplateProps = {
  actionLabel: string
  actionUrl: string
  body: string
  headline: string
  preview: string
  to: string
}

export function ActionEmailTemplate({
  actionLabel,
  actionUrl,
  body,
  headline,
  preview,
  to,
}: ActionEmailTemplateProps) {
  const logoUrl = new URL(EMAIL_LOGO_PATH, process.env.BETTER_AUTH_URL ?? FALLBACK_URL).toString()

  return (
    <Html>
      <Head />
      <Preview>{preview}</Preview>
      <Tailwind>
        <Body
          className="my-auto mx-auto font-sans px-2 antialiased"
          style={{
            backgroundColor: emailTheme.background,
            color: emailTheme.foreground,
          }}
        >
          <Container className="my-[40px] mx-auto p-[20px] max-w-[465px]">
            <Section className="mt-[24px]">
              <Img
                alt="Classy"
                className="my-0 mx-auto"
                height="42"
                src={logoUrl}
                width="42"
              />
            </Section>

            <Heading
              className="text-[24px] font-semibold p-0 my-[30px] mx-0 text-center tracking-tight"
              style={{ color: emailTheme.foreground }}
            >
              {headline}
            </Heading>

            <Text
              className="text-[16px] leading-[24px]"
              style={{ color: emailTheme.foreground }}
            >
              {body}
            </Text>

            <Section className="text-center mt-[24px] mb-[24px]">
              <Button
                className="rounded-lg text-[14px] font-medium no-underline text-center px-4 py-2.5"
                href={actionUrl}
                style={{
                  backgroundColor: emailTheme.buttonBackground,
                  border: `1px solid ${emailTheme.buttonBorder}`,
                  color: emailTheme.buttonForeground,
                }}
              >
                {actionLabel}
              </Button>
            </Section>

            <Text
              className="text-[16px] leading-[24px]"
              style={{ color: emailTheme.foreground }}
            >
              or copy and paste this URL into your browser:
            </Text>

            <Text
              className="text-[16px] leading-[24px]"
              style={{ color: emailTheme.foreground }}
            >
              <Link
                className="underline rounded-md"
                href={actionUrl}
                style={{ color: emailTheme.link }}
              >
                {actionUrl}
              </Link>
            </Text>

            <Text
              className="text-[14px] leading-[24px] mt-[36px]"
              style={{ color: emailTheme.mutedForeground }}
            >
              This email was intended for{' '}
              <Link
                className="underline"
                href={`mailto:${to}`}
                style={{ color: emailTheme.mutedLink }}
              >
                {to}
              </Link>
              . If you think this is a mistake, you can safely ignore this
              email.
            </Text>
          </Container>
        </Body>
      </Tailwind>
    </Html>
  )
}
