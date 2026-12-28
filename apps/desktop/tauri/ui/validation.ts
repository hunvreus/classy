import { config } from 'zod/v4/core'

// The packaged editor disallows eval. Skip Zod's code generation probe before loading schemas.
config({ jitless: true })
