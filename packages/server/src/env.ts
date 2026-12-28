import { config } from 'dotenv'

config({ path: ['.env.local', '.env'], quiet: true })

const secretMinLength = 32

export function assertProductionEnv(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV !== 'production') {
    return
  }

  const errors: string[] = []

  requireValue(env, errors, 'CLASSY_DOMAIN')
  requireValue(env, errors, 'BETTER_AUTH_URL')
  requireValue(env, errors, 'DATABASE_URL')
  requireSecret(env, errors, 'BETTER_AUTH_SECRET')
  requireSecret(env, errors, 'COLLAB_TOKEN_SECRET')
  requireSecret(env, errors, 'COLLAB_INTERNAL_SECRET')

  const classyDomain = env.CLASSY_DOMAIN?.trim()
  const authUrl = env.BETTER_AUTH_URL?.trim()
  if (classyDomain && authUrl !== `https://${classyDomain}`) {
    errors.push(`BETTER_AUTH_URL must be https://${classyDomain}`)
  }
  if (classyDomain && (classyDomain === 'localhost' || classyDomain === '127.0.0.1' || classyDomain.includes('://') || classyDomain.includes('/'))) {
    errors.push('CLASSY_DOMAIN must be a bare production hostname')
  }
  if (authUrl?.startsWith('http://')) {
    errors.push('BETTER_AUTH_URL must use https in production')
  }

  assertAuth(env, errors)

  if (errors.length > 0) {
    throw new Error(`Invalid production environment:\n${errors.map((error) => `- ${error}`).join('\n')}`)
  }
}

function assertAuth(env: NodeJS.ProcessEnv, errors: string[]) {
  const emailProvider = env.EMAIL_PROVIDER?.trim().toLowerCase()
  const hasGoogle = Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim())
  const hasGithub = Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim())
  const hasEmail = emailProvider === 'resend' || emailProvider === 'smtp'

  if (!hasEmail && !hasGoogle && !hasGithub) {
    errors.push('Configure at least one auth method: email, Google, or GitHub')
  }

  if (!hasEmail) {
    return
  }

  requireValue(env, errors, 'EMAIL_FROM')
  if (emailProvider === 'resend') {
    requireValue(env, errors, 'RESEND_API_KEY')
    return
  }
  if (emailProvider === 'smtp') {
    requireValue(env, errors, 'SMTP_HOST')
    requireValue(env, errors, 'SMTP_PORT')
    requireValue(env, errors, 'SMTP_USER')
    requireValue(env, errors, 'SMTP_PASS')
    return
  }
}

function requireValue(env: NodeJS.ProcessEnv, errors: string[], name: string) {
  const value = env[name]?.trim()
  if (!value) {
    errors.push(`${name} is required`)
    return
  }
  if (value.includes('replace') || value.includes('example.com')) {
    errors.push(`${name} still looks like a placeholder`)
  }
}

function requireSecret(env: NodeJS.ProcessEnv, errors: string[], name: string) {
  requireValue(env, errors, name)
  const value = env[name]?.trim()
  if (value && value.length < secretMinLength) {
    errors.push(`${name} should be at least ${secretMinLength} characters`)
  }
}
