import { routeMetadata } from '../../src/lib/seo/siteMeta.js'

// The field agent portal (served at agents.newtolet.com). Private to agents: never indexed.
export const metadata = routeMetadata('private', {
  path: '/agent/',
  title: 'NewTolet Agents | NewTolet.Com',
  description: 'Field agent portal of NewTolet.',
})

export default function RouteLayout({ children }) {
  return children
}
