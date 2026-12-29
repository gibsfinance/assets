/**
 * Runs the production daily charge once, as the collection pass does, against the database the environment names.
 * The billing journey runs it through `node --import register-hooks.ts` from the server, so its imports resolve.
 */
import { runDailyChargeForProduction } from '../../../server/src/bin/daily-charge'

await runDailyChargeForProduction({ log: (line) => console.log(line) })
