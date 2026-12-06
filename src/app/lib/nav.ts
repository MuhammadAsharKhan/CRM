import { useLocation } from 'react-router'

/**
 * Route targets that stay inside the current tree.
 *
 * The demo renders the same pages under `/demo`, so a hard-coded `/contacts`
 * would jump a visitor out of the demo and into the sign-in gate. Pages call
 * `href('/contacts/' + id)` and get `/demo/contacts/…` inside the demo.
 */
export function useHref(): (path: string) => string {
  const { pathname } = useLocation()
  const base = pathname.startsWith('/demo') ? '/demo' : ''
  return (path: string) => `${base}${path}`
}
