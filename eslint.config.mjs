import next from 'eslint-config-next/core-web-vitals'

const config = [
  { ignores: ['.next/**', 'next-env.d.ts', 'legacy/**', 'supabase/**', 'data/**', 'scripts/**', 'tests/**', 'src/**', 'database/**'] },
  ...next,
  // The same rules as before the upgrade. These came with it (React Compiler and
  // plain links); following them changes behaviour and is work of its own.
  {
    rules: {
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/immutability': 'off',
      '@next/next/no-html-link-for-pages': 'off',
    },
  },
]
export default config
