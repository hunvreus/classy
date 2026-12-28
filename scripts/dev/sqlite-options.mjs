import { resolve } from 'node:path'

export const sqliteBuild = (local) => ({
  entryPoints: [local ? 'scripts/dev/local.ts' : 'apps/server/src/start.ts'],
  outfile: local ? '.output/server/local.mjs' : '.output/server/index.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  tsconfig: 'tsconfig.json',
  banner: {
    js: "import {createRequire as nodeRequire} from 'node:module';const require=nodeRequire(import.meta.url)",
  },
  alias: {
    ...(process.env.CLASSY_DEPLOYMENT && { '@/server/deployment': resolve(process.env.CLASSY_DEPLOYMENT, 'server.ts') }),
    yjs: './apps/server/src/yjs.cjs',
    ...(local && { dotenv: './scripts/dev/local-env.ts' }),
  },
})
