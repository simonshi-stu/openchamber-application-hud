import { runHud05InteractiveCheck, createHud05InteractiveServer } from '../integrations/openchamber/service/hud-05-interactive.js';

function optionValue(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.find((item) => item.startsWith(prefix));
  return value ? value.slice(prefix.length) : fallback;
}

const scenario = optionValue('scenario', 'happy');
const check = process.argv.includes('--check');

if (check) {
  try {
    const result = await runHud05InteractiveCheck({ scenario });
    console.log(JSON.stringify({
      schemaVersion: result.schemaVersion,
      scenario: result.scenario,
      status: result.status,
      networkCalls: result.networkCalls,
      synthetic: result.synthetic,
      nonInteractiveCheck: result.nonInteractiveCheck,
      interactiveActionsSimulated: result.interactiveActionsSimulated,
      actionResults: result.actionResults,
      realSubmission: false,
      reportPath: result.final.report.path,
    }, null, 2));
    if (result.networkCalls !== 0 || result.actionResults.some((value) => value !== true)) process.exitCode = 1;
  } catch (error) {
    console.error(error?.stack || error?.message || String(error));
    process.exitCode = 1;
  }
} else {
  let app = null;
  let stopping = null;
  const stop = async () => {
    if (stopping) return stopping;
    stopping = (async () => {
      if (app) await app.stop();
    })();
    return stopping;
  };
  process.once('SIGINT', () => { void stop().finally(() => process.exit(0)); });
  process.once('SIGTERM', () => { void stop().finally(() => process.exit(0)); });
  try {
    app = await createHud05InteractiveServer({ scenario });
    console.log(JSON.stringify({
      schemaVersion: app.schemaVersion,
      url: app.url,
      origin: app.origin,
      port: app.port,
      scenario: app.scenario,
      synthetic: true,
      externalNetwork: false,
      realSubmission: false,
      note: '打开 url 进入一页离线试用；按 Ctrl+C 关闭并清理专用合成 sandbox。',
    }, null, 2));
    await new Promise(() => {});
  } catch (error) {
    await stop().catch(() => {});
    console.error(error?.stack || error?.message || String(error));
    process.exitCode = 1;
  }
}
