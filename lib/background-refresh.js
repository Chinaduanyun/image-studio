const { loadApiMarketConfig } = require('./api-market-config');
const { sanitizeErrorMessage } = require('./api-market-client');
const { loadDataStore, withDataStoreMutation } = require('./store');
const { logNeedsRefresh, refreshLogsFromUpstream, markStaleSubmittingUnknown } = require('./spend-logs');

let backgroundRefreshInFlight = false;
let stopped = false;
const waiters = [];
async function stopBackgroundRefresh() {
  stopped = true;
  if (backgroundRefreshInFlight) await new Promise(resolve => waiters.push(resolve));
}

async function refreshPendingLogsInBackground() {
  if (stopped || backgroundRefreshInFlight) return;
  backgroundRefreshInFlight = true;
  try {
    await withDataStoreMutation((latestData) => markStaleSubmittingUnknown(latestData));
    await require('./image-task-runner').recoverTasks();
    try { await require('./openai-image-runtime').getOpenAIImageRuntime().runner.pollPending(); }
    catch(error) {
      if(error?.code==='STORE_COMMIT_UNCERTAIN' || !require('./store').getDataStoreReadiness().ready) throw error;
      // A direct receipt fault must not suppress independent legacy polling.
      console.error('Direct background refresh needs attention.');
    }
    const config = loadApiMarketConfig();
    if (!config.apiKey?.trim()) return;
    const data = loadDataStore();
    const logs = data.spendLogs.slice().reverse().filter(logNeedsRefresh);
    if (!logs.length) return;
    await refreshLogsFromUpstream(data, logs, config, 50);
  } catch (error) {
    console.error(`Background task refresh failed: ${sanitizeErrorMessage(error)}`);
  } finally {
    backgroundRefreshInFlight = false;
    for (const resolve of waiters.splice(0)) resolve();
  }
}

module.exports = {
  refreshPendingLogsInBackground, stopBackgroundRefresh
};
