export function onboardingRedirectHref(location: {
  hash: string
  pathname: string
  searchStr: string
}) {
  const hash = location.hash.replace(/^#/, '')
  return `${location.pathname}${location.searchStr}${hash ? `#${hash}` : ''}`
}
