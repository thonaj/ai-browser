// AI Browser - Popup UI
// Displays connection status and activity log

const statusEl = document.getElementById('status');
const statusTextEl = document.getElementById('status-text');
const nativeStatusEl = document.getElementById('native-status');
const tabStatusEl = document.getElementById('tab-status');
const tabUrlEl = document.getElementById('tab-url');
const logContainer = document.getElementById('log-container');

// Connect to background script
const port = chrome.runtime.connect({ name: 'popup' });

port.onMessage.addListener((msg) => {
  switch (msg.type) {
    case 'status':
      updateStatus(msg);
      break;
    case 'log':
      addLogEntry(msg);
      break;
  }
});

// Request initial status
port.postMessage({ type: 'get_status' });

function updateStatus(status) {
  const connected = status.nativeConnected;
  statusEl.className = `status ${connected ? 'connected' : 'disconnected'}`;
  statusTextEl.textContent = connected ? 'Connected' : 'Disconnected';
  nativeStatusEl.textContent = connected ? 'Connected' : 'Not connected';
  tabStatusEl.textContent = status.tabId ? `Tab #${status.tabId}` : 'None';
  tabUrlEl.textContent = status.tabUrl || '-';
}

function addLogEntry(entry) {
  const div = document.createElement('div');
  div.className = 'log-entry';
  const time = new Date(entry.timestamp).toLocaleTimeString();
  const toolClass = entry.level === 'error' ? 'error' : 'tool';
  div.innerHTML = `<span class="time">${time}</span> [<span class="${toolClass}">${entry.tool || 'system'}</span>] ${entry.message}`;
  logContainer.appendChild(div);
  logContainer.scrollTop = logContainer.scrollHeight;

  // Keep last 50 entries
  while (logContainer.children.length > 50) {
    logContainer.removeChild(logContainer.firstChild);
  }
}

document.getElementById('btn-reconnect').addEventListener('click', () => {
  port.postMessage({ type: 'reconnect' });
});

document.getElementById('btn-clear-log').addEventListener('click', () => {
  logContainer.innerHTML = '<div class="log-entry">Log cleared</div>';
});
