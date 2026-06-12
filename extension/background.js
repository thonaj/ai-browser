// AI Browser - Background Service Worker
//
// This is the core of the extension. It:
// 1. Connects to the Native Messaging Host (Node.js MCP server)
// 2. Listens for tool call requests from the native host
// 3. Executes them using browser APIs (chrome.debugger, chrome.tabs, etc.)
// 4. Sends results back via Native Messaging
//
// The chrome.debugger API is the same protocol Chrome DevTools uses,
// making all requests indistinguishable from a real user.

// ============================================================
// State
// ============================================================

let nativePort = null;
let dedicatedTabId = null;
let debuggerAttached = false;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 10;
const RECONNECT_DELAY = 2000;

// Pending requests from native host
const pendingRequests = new Map();

// ============================================================
// Native Messaging Connection
// ============================================================

function connectNative() {
  try {
    nativePort = chrome.runtime.connectNative('com.ai.browser.native');

    nativePort.onMessage.addListener((message) => {
      handleNativeMessage(message);
    });

    nativePort.onDisconnect.addListener(() => {
      console.error('[AI Browser] Native host disconnected');
      nativePort = null;

      // Reject all pending requests
      for (const [id, pending] of pendingRequests) {
        pending.reject(new Error('Native host disconnected'));
        pendingRequests.delete(id);
      }

      // Try to reconnect
      scheduleReconnect();
    });

    console.error('[AI Browser] Connected to native host');
    reconnectAttempts = 0;

    // Send ready signal
    nativePort.postMessage({
      type: 'ready',
      timestamp: Date.now()
    });

    // Ensure dedicated tab exists
    ensureDedicatedTab();

    // Update popup
    broadcastStatus();

    return true;
  } catch (error) {
    console.error(`[AI Browser] Failed to connect native host: ${error}`);
    scheduleReconnect();
    return false;
  }
}

function scheduleReconnect() {
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    console.error('[AI Browser] Max reconnection attempts reached');
    return;
  }

  reconnectAttempts++;
  const delay = RECONNECT_DELAY * Math.min(reconnectAttempts, 5);
  console.error(`[AI Browser] Reconnecting in ${delay}ms (attempt ${reconnectAttempts})`);

  setTimeout(() => {
    connectNative();
  }, delay);
}

// ============================================================
// Message Handling
// ============================================================

function handleNativeMessage(message) {
  if (message.type === 'request') {
    handleToolRequest(message);
  }
}

async function handleToolRequest(request) {
  const { id, tool, args } = request;

  try {
    let result;

    switch (tool) {
      case 'browser_fetch':
        result = await handleFetch(args);
        break;
      case 'browser_navigate':
        result = await handleNavigate(args);
        break;
      case 'browser_snapshot':
        result = await handleSnapshot();
        break;
      case 'browser_evaluate':
        result = await handleEvaluate(args);
        break;
      case 'browser_get_cookies':
        result = await handleGetCookies(args);
        break;
      case 'browser_screenshot':
        result = await handleScreenshot(args);
        break;
      case 'browser_click':
        result = await handleClick(args);
        break;
      case 'browser_type':
        result = await handleType(args);
        break;
      case 'browser_extract':
        result = await handleExtract(args);
        break;
      case 'browser_scroll':
        result = await handleScroll(args);
        break;
      default:
        throw new Error(`Unknown tool: ${tool}`);
    }

    sendResponse(id, result);
  } catch (error) {
    sendError(id, error.message);
  }
}

function sendResponse(id, result) {
  if (nativePort) {
    nativePort.postMessage({
      type: 'response',
      id,
      result
    });
  }
}

function sendError(id, error) {
  if (nativePort) {
    nativePort.postMessage({
      type: 'error',
      id,
      error
    });
  }
}

// ============================================================
// Dedicated Tab Management
// ============================================================

async function ensureDedicatedTab() {
  try {
    // Check if our dedicated tab still exists
    if (dedicatedTabId) {
      try {
        const tab = await chrome.tabs.get(dedicatedTabId);
        if (tab && !tab.discarded) {
          return dedicatedTabId;
        }
      } catch {
        // Tab no longer exists
        dedicatedTabId = null;
      }
    }

    // Create a new dedicated tab (hidden, in the background)
    const tab = await chrome.tabs.create({
      url: 'about:blank',
      active: false, // Don't steal focus
      pinned: false
    });

    dedicatedTabId = tab.id;
    console.error(`[AI Browser] Created dedicated tab: ${dedicatedTabId}`);

    // Attach debugger to the dedicated tab
    await attachDebugger(dedicatedTabId);

    broadcastStatus();
    return dedicatedTabId;
  } catch (error) {
    console.error(`[AI Browser] Failed to create dedicated tab: ${error}`);
    throw error;
  }
}

async function attachDebugger(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    debuggerAttached = true;

    // Enable necessary domains
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Page.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable');

    console.error(`[AI Browser] Debugger attached to tab ${tabId}`);
  } catch (error) {
    console.error(`[AI Browser] Failed to attach debugger: ${error}`);
    debuggerAttached = false;
    throw error;
  }
}

// ============================================================
// Tool Implementations
// ============================================================

/**
 * browser_fetch: Make an HTTP request using the browser's native fetch().
 *
 * Approach C: Try page context first (uses existing session/cookies),
 * fall back to navigating a hidden tab.
 */
async function handleFetch(args) {
  const { url, options = {} } = args;
  const tabId = await ensureDedicatedTab();

  // First attempt: Use Runtime.evaluate to call fetch() from page context
  try {
    const fetchCode = `
      (async () => {
        try {
          const response = await fetch(${JSON.stringify(url)}, {
            method: ${JSON.stringify(options.method || 'GET')},
            headers: ${JSON.stringify(options.headers || {})},
            body: ${options.body ? JSON.stringify(options.body) : 'undefined'}
          });

          const contentType = response.headers.get('content-type') || '';
          let body;
          if (contentType.includes('application/json')) {
            body = await response.json();
          } else {
            body = await response.text();
          }

          const headers = {};
          response.headers.forEach((value, key) => {
            headers[key] = value;
          });

          return {
            status: response.status,
            statusText: response.statusText,
            headers: headers,
            body: body,
            url: response.url,
            fromPageContext: true
          };
        } catch (e) {
          return { error: e.message, fromPageContext: true };
        }
      })()
    `;

    const result = await chrome.debugger.sendCommand(
      { tabId },
      'Runtime.evaluate',
      {
        expression: fetchCode,
        awaitPromise: true,
        returnByValue: true
      }
    );

    if (result?.result?.value) {
      const data = result.result.value;
      if (!data.error) {
        return data;
      }
      // If page context failed, fall through to hidden tab approach
      console.error(`[AI Browser] Page context fetch failed: ${data.error}, falling back to navigation`);
    }
  } catch (error) {
    console.error(`[AI Browser] Page context fetch error: ${error}, falling back to navigation`);
  }

  // Fallback: Navigate the dedicated tab and capture the response
  return await handleFetchViaNavigation(tabId, url, options);
}

/**
 * Fallback fetch: Navigate the dedicated tab to the URL and capture
 * the network response using chrome.debugger.
 */
async function handleFetchViaNavigation(tabId, url, options) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('Fetch via navigation timed out'));
    }, 30000);

    let responseData = null;
    let responseBody = '';

    const onEvent = async (source, method, params) => {
      if (method === 'Network.responseReceived' && params.requestId) {
        const request = params.request;
        if (request.url === url || request.url.startsWith(url.split('?')[0])) {
          responseData = {
            status: request.status,
            statusText: request.statusText,
            headers: request.headers,
            url: request.url,
            fromPageContext: false
          };

          // Get the response body
          try {
            const bodyResult = await chrome.debugger.sendCommand(
              { tabId },
              'Network.getResponseBody',
              { requestId: params.requestId }
            );
            responseBody = bodyResult.body;
          } catch {
            responseBody = '';
          }
        }
      }

      if (method === 'Page.frameStoppedLoading') {
        cleanup();

        if (responseData) {
          responseData.body = responseBody;
          resolve(responseData);
        } else {
          // Try to get page content as fallback
          try {
            const result = await chrome.debugger.sendCommand(
              { tabId },
              'Runtime.evaluate',
              {
                expression: 'document.body?.innerText || document.documentElement.outerHTML',
                returnByValue: true
              }
            );
            resolve({
              status: 200,
              body: result?.result?.value || '',
              fromPageContext: false,
              note: 'Captured via page content (network response not intercepted)'
            });
          } catch {
            reject(new Error('Failed to capture response'));
          }
        }
      }
    };

    const cleanup = () => {
      clearTimeout(timeout);
      chrome.debugger.onEvent.removeListener(onEvent);
    };

    chrome.debugger.onEvent.addListener(onEvent);

    // Navigate to the URL
    chrome.tabs.update(tabId, { url });
  });
}

/**
 * browser_navigate: Navigate the dedicated tab to a URL.
 */
async function handleNavigate(args) {
  const tabId = await ensureDedicatedTab();

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.debugger.onEvent.removeListener(onNavigated);
      reject(new Error('Navigation timed out'));
    }, 30000);

    const onNavigated = (source, method, params) => {
      if (method === 'Page.frameNavigated') {
        clearTimeout(timeout);
        chrome.debugger.onEvent.removeListener(onNavigated);
        resolve({
          url: params.frame.url,
          title: params.frame.title || '',
          tabId: tabId
        });
      }
    };

    chrome.debugger.onEvent.addListener(onNavigated);
    chrome.tabs.update(tabId, { url: args.url });
  });
}

/**
 * browser_snapshot: Get the current page content.
 */
async function handleSnapshot() {
  const tabId = dedicatedTabId || await ensureDedicatedTab();

  try {
    // Try to get snapshot via content script
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        return {
          url: window.location.href,
          title: document.title,
          text: document.body?.innerText || '',
          headings: Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).map(h => ({
            level: parseInt(h.tagName[1]),
            text: h.textContent?.trim() || ''
          })),
          links: Array.from(document.querySelectorAll('a[href]')).map(a => ({
            text: a.textContent?.trim() || '',
            href: a.href
          })),
          meta: (() => {
            const meta = {};
            document.querySelectorAll('meta').forEach(m => {
              const name = m.getAttribute('name') || m.getAttribute('property');
              const content = m.getAttribute('content');
              if (name && content) meta[name] = content;
            });
            return meta;
          })()
        };
      }
    });

    if (results && results[0] && results[0].result) {
      return results[0].result;
    }

    throw new Error('Failed to get snapshot');
  } catch (error) {
    // Fallback: use debugger to evaluate
    const result = await chrome.debugger.sendCommand(
      { tabId },
      'Runtime.evaluate',
      {
        expression: '({ url: location.href, title: document.title, text: document.body?.innerText || "" })',
        returnByValue: true
      }
    );
    return result?.result?.value || { error: error.message };
  }
}

/**
 * browser_evaluate: Execute JavaScript in the page context.
 */
async function handleEvaluate(args) {
  const tabId = dedicatedTabId || await ensureDedicatedTab();

  const result = await chrome.debugger.sendCommand(
    { tabId },
    'Runtime.evaluate',
    {
      expression: args.code,
      awaitPromise: true,
      returnByValue: true
    }
  );

  if (result?.result?.value !== undefined) {
    return { result: result.result.value };
  } else if (result?.result?.type) {
    return { result: result.result };
  } else if (result?.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || 'Evaluation error');
  }

  return { result: null };
}

/**
 * browser_get_cookies: Get cookies for a domain.
 */
async function handleGetCookies(args) {
  const cookies = await chrome.cookies.getAll({ url: args.url });
  return {
    cookies: cookies.map(c => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      expirationDate: c.expirationDate
    })),
    count: cookies.length
  };
}

/**
 * browser_screenshot: Take a screenshot of the current tab.
 */
async function handleScreenshot(args) {
  const tabId = dedicatedTabId || await ensureDedicatedTab();

  // Make the tab active briefly to capture screenshot
  await chrome.tabs.update(tabId, { active: true });

  // Wait a moment for the tab to be visible
  await new Promise(r => setTimeout(r, 500));

  const dataUrl = await chrome.tabs.captureVisibleTab(
    null, // current window
    { format: 'png' }
  );

  return {
    screenshot: dataUrl,
    format: 'png',
    filename: args.filename || null
  };
}

/**
 * browser_click: Click an element on the page.
 */
async function handleClick(args) {
  const tabId = dedicatedTabId || await ensureDedicatedTab();

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: (target) => {
      // Find element by text, selector, placeholder, aria-label, or name
      let el = null;

      // Try by text
      const allElements = document.querySelectorAll('a, button, span, div, label, input, textarea');
      for (const e of allElements) {
        if (e.textContent?.trim() === target || e.textContent?.trim().includes(target)) {
          el = e;
          break;
        }
      }

      // Try as CSS selector
      if (!el) {
        try { el = document.querySelector(target); } catch {}
      }

      // Try by placeholder
      if (!el) el = document.querySelector(`[placeholder="${target}"]`);

      // Try by aria-label
      if (!el) el = document.querySelector(`[aria-label="${target}"]`);

      // Try by name
      if (!el) el = document.querySelector(`[name="${target}"]`);

      if (!el) return { success: false, error: `Element not found: ${target}` };

      el.click();
      return { success: true, tag: el.tagName, text: (el.textContent || '').trim().substring(0, 100) };
    },
    args: [args.target]
  });

  if (results && results[0] && results[0].result) {
    return results[0].result;
  }

  throw new Error('Failed to click element');
}

/**
 * browser_type: Type text into an input field.
 */
async function handleType(args) {
  const tabId = dedicatedTabId || await ensureDedicatedTab();

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: (target, text, submit) => {
      let el = null;

      // Try by text
      const allElements = document.querySelectorAll('a, button, span, div, label, input, textarea');
      for (const e of allElements) {
        if (e.textContent?.trim() === target || e.textContent?.trim().includes(target)) {
          el = e;
          break;
        }
      }

      // Try as CSS selector
      if (!el) {
        try { el = document.querySelector(target); } catch {}
      }

      // Try by placeholder
      if (!el) el = document.querySelector(`[placeholder="${target}"]`);

      // Try by aria-label
      if (!el) el = document.querySelector(`[aria-label="${target}"]`);

      // Try by name
      if (!el) el = document.querySelector(`[name="${target}"]`);

      if (!el) return { success: false, error: `Element not found: ${target}` };

      el.focus();

      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        el.value = text;
      } else {
        el.textContent = text;
      }

      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));

      if (submit) {
        const form = el.closest('form');
        if (form) {
          form.dispatchEvent(new Event('submit', { bubbles: true }));
        } else {
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        }
      }

      return { success: true, tag: el.tagName };
    },
    args: [args.target, args.text, args.submit || false]
  });

  if (results && results[0] && results[0].result) {
    return results[0].result;
  }

  throw new Error('Failed to type text');
}

/**
 * browser_extract: Extract data from the page using a CSS selector.
 */
async function handleExtract(args) {
  const tabId = dedicatedTabId || await ensureDedicatedTab();

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: (selector) => {
      const elements = document.querySelectorAll(selector);
      return Array.from(elements).map((el, index) => ({
        index,
        tag: el.tagName,
        text: el.textContent?.trim() || '',
        html: el.innerHTML?.trim() || '',
        href: el.href || undefined,
        src: el.src || undefined,
        alt: el.alt || undefined,
        value: el.value || undefined,
        attributes: (() => {
          const attrs = {};
          for (const attr of el.attributes) {
            attrs[attr.name] = attr.value;
          }
          return attrs;
        })()
      }));
    },
    args: [args.selector]
  });

  if (results && results[0] && results[0].result) {
    return {
      data: results[0].result,
      count: results[0].result.length
    };
  }

  throw new Error('Failed to extract data');
}

/**
 * browser_scroll: Scroll the page.
 */
async function handleScroll(args) {
  const tabId = dedicatedTabId || await ensureDedicatedTab();

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: (x, y) => {
      window.scrollBy({ left: x, top: y, behavior: 'smooth' });
      return { scrollX: window.scrollX, scrollY: window.scrollY };
    },
    args: [args.x, args.y]
  });

  if (results && results[0] && results[0].result) {
    return results[0].result;
  }

  throw new Error('Failed to scroll');
}

// ============================================================
// Popup Communication
// ============================================================

function broadcastStatus() {
  chrome.runtime.sendMessage({
    type: 'status',
    nativeConnected: nativePort !== null,
    tabId: dedicatedTabId,
    tabUrl: dedicatedTabId ? null : null // Will be populated on navigation
  }).catch(() => {
    // Popup may not be open, ignore
  });
}

// Listen for popup connections
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'popup') {
    port.onMessage.addListener((msg) => {
      if (msg.type === 'get_status') {
        port.postMessage({
          type: 'status',
          nativeConnected: nativePort !== null,
          tabId: dedicatedTabId,
          tabUrl: null
        });
      } else if (msg.type === 'reconnect') {
        connectNative();
      }
    });
  }
});

// ============================================================
// Extension Lifecycle
// ============================================================

// Connect to native host on install/startup
chrome.runtime.onInstalled.addListener(() => {
  console.error('[AI Browser] Extension installed');
  connectNative();
});

chrome.runtime.onStartup.addListener(() => {
  console.error('[AI Browser] Browser started');
  connectNative();
});

// Try to connect immediately
connectNative();

// Keep service worker alive by maintaining the native connection
setInterval(() => {
  if (nativePort) {
    // Send a heartbeat to keep the connection alive
    nativePort.postMessage({ type: 'heartbeat', timestamp: Date.now() });
  }
}, 25000);
