import { runHud04VirtualTrial } from '../integrations/openchamber/service/hud-04-virtual.js';

const scenario = process.argv[2] || 'happy';

try {
  const result = await runHud04VirtualTrial({ scenario });
  console.log(JSON.stringify({
    schemaVersion: result.schemaVersion,
    status: result.status,
    scenario,
    reportPath: result.reportPath,
    networkCalls: result.calls.network,
    synthetic: result.synthetic,
    realSubmission: false,
  }, null, 2));
  if (result.status !== 'completed' || result.calls.network !== 0) process.exitCode = 1;
} catch (error) {
  console.error(error?.stack || error?.message || String(error));
  process.exitCode = 1;
}
