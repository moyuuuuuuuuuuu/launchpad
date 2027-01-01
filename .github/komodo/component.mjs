import { sendNotification } from './autocicd.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

const service = process.argv[2]
const digest = process.env.DIGEST
if (!/^[a-z-]+$/.test(service) || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw Error('Invalid component or digest')
async function request(op, wait = 0) {
  const response = await sendNotification(op, { service, digest })
  if (response.status === 423 && op === 'component/deploy' && wait < 100) {
    // The NAS declined this request before staging any write.
    await sleep(15000)
    return request(op, wait + 1)
  }
  if (!response.ok) throw Error('NAS ' + op + ' rejected (HTTP ' + response.status + '). Inspect the run before retrying.')
  return response.json()
}
if (process.env.DEPLOY !== 'true') {
  if (process.env.REQUESTED === 'true')
    throw new Error('NAS_DEPLOY_ENABLED is not enabled')
  const check = await request('component/check')
  if (check.verified !== true)
    throw new Error('Missing preflight receipt')
  console.log('Preflight passed without deployment', service, digest)
  process.exit(0)
}
const receipt = await request('component/deploy')
if (receipt.accepted !== true) throw Error('Missing receipt')
for (let attempt = 0; attempt < 150; attempt++) {
  await sleep(10000)
  const result = await request('component/status')
  if (result.status !== 'Complete') continue
  if (result.success !== true) throw Error('Component deployment failed')
  console.log('Komodo verified completion for', service, digest)
  process.exit(0)
}
throw Error('Unknown final state. Check Komodo before any retry.')
