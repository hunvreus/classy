export type AuthMethods = {
  email: boolean
  google: boolean
  github: boolean
}

export function parseAuthMethods(value: unknown): AuthMethods {
  if (!value || typeof value !== 'object' ||
      !('email' in value && typeof value.email === 'boolean') ||
      !('google' in value && typeof value.google === 'boolean') ||
      !('github' in value && typeof value.github === 'boolean')) {
    throw new Error('Invalid sign-in methods')
  }
  return {
    email: value.email, google: value.google, github: value.github,
  }
}
