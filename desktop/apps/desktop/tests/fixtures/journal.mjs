import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

// Resolve the production journal's extensionless imports as the renderer
// does. Keep the test entry point independent of the launch directory.
const input = fileURLToPath(new URL('../../src/chat/journal.ts', import.meta.url))
const bundle = await rolldown({input, platform: 'node'})
let code
try {
  const {output} = await bundle.generate({format: 'es'})
  code = output[0].code
} finally {
  await bundle.close()
}

export const {compact, expand} = await import(
  'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
)
