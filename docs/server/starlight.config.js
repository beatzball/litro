export const siteConfig = {
  title: 'Litro',
  description: 'One framework for building sites, creating agents and serving them over MCP — web components, a Nitro server, and tools that return a real rendered component.',
  nav: [
    { label: 'Docs', href: '/docs' },
    { label: 'Blog', href: '/blog' },
    { label: 'Compare', href: '/compare' },
    { label: 'GitHub', href: 'https://github.com/beatzball/litro' },
  ],
  sidebar: [
    {
      label: 'Getting Started',
      items: [
        { label: 'Introduction', slug: 'introduction' },
        { label: 'Getting Started', slug: 'getting-started' },
        { label: 'Configuration', slug: 'configuration' },
        { label: 'Upgrading', slug: 'upgrading' },
        { label: 'Upgrading to Nitro v3', slug: 'upgrading-to-nitro-v3' },
        { label: 'Known Gaps', slug: 'known-gaps' },
      ],
    },
    {
      label: 'Core Concepts',
      items: [
        { label: 'Routing', slug: 'core-concepts/routing' },
        { label: 'SSR', slug: 'core-concepts/ssr' },
        { label: 'Data Fetching', slug: 'core-concepts/data-fetching' },
        { label: 'Client Router', slug: 'core-concepts/client-router' },
      ],
    },
    {
      label: 'Features',
      items: [
        { label: 'API Routes', slug: 'api-routes' },
        { label: 'Server Actions', slug: 'server-actions' },
        { label: 'Agents', slug: 'agents' },
        { label: 'MCP Apps', slug: 'mcp-apps' },
        { label: 'MCP Server', slug: 'mcp-server' },
        { label: 'Content Layer', slug: 'content-layer' },
        { label: 'Static Generation', slug: 'ssg' },
        { label: 'OG Images', slug: 'og-images' },
        { label: 'LitroRouter', slug: 'litro-router' },
      ],
    },
    {
      label: 'Adapters',
      items: [
        { label: 'Overview', slug: 'adapters/overview' },
        { label: 'Lit', slug: 'adapters/lit' },
        { label: 'FAST Element', slug: 'adapters/fast' },
        { label: 'ElenaJS', slug: 'adapters/elena' },
        { label: 'Switching Adapters', slug: 'adapters/switching' },
      ],
    },
    {
      label: 'Recipes',
      items: [
        { label: 'Fullstack App', slug: 'recipes/fullstack' },
        { label: '11ty Blog', slug: 'recipes/11ty-blog' },
        { label: 'Starlight Docs', slug: 'recipes/starlight' },
        { label: 'Supernova', slug: 'recipes/supernova' },
      ],
    },
    {
      label: 'Deployment',
      items: [
        { label: 'GitHub Pages', slug: 'deployment/github-pages' },
        { label: 'Coolify', slug: 'deployment/coolify' },
      ],
    },
    {
      label: 'Packages',
      items: [
        { label: '@beatzball/litro',        slug: 'packages/litro' },
        { label: '@beatzball/litro-router', slug: 'packages/litro-router' },
        { label: '@beatzball/create-litro', slug: 'packages/create-litro' },
        { label: '@beatzball/litro-agent',  slug: 'packages/litro-agent' },
      ],
    },
    {
      label: 'Migrate',
      items: [
        { label: 'From Next.js', slug: 'migrate/from-nextjs' },
        { label: 'From Nuxt.js', slug: 'migrate/from-nuxt' },
        { label: 'From React (to Lit)', slug: 'migrate/from-react' },
        { label: 'From React (to FAST)', slug: 'migrate/from-react-to-fast' },
        { label: 'From React (to ElenaJS)', slug: 'migrate/from-react-to-elena' },
      ],
    },
    {
      label: 'Contributing',
      items: [
        { label: 'Contributing', slug: 'contributing' },
      ],
    },
  ],
  // The content this site renders lives in packages/docs-content, NOT in
  // docs/. This base plus the page's own `/content/<collection>/<slug>.md`
  // is the real path in the repository; it used to say `/docs`, which built
  // a URL to a file that has never existed.
  editUrlBase: 'https://github.com/beatzball/litro/edit/main/packages/docs-content',
};
