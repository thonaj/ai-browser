# AI Browser Implementation Plan

**Goal:** Build a Chrome Extension + Native Messaging MCP server that lets AI agents make HTTP requests indistinguishable from a real human user, bypassing anti-bot systems.

**Architecture:**
- Chrome Extension uses `chrome.debugger` API (same protocol as DevTools) to make real browser requests
- Native Messaging Host bridges between Cline (stdio MCP) and the extension
- All requests use the browser's real TLS, HTTP/2, headers, cookies, and JS engine — zero detectable automation footprint

**Tech Stack:** TypeScript, Node.js, Chrome Extensions API (MV3), `chrome.debugger` API

---

### Task 1: Scaffold the Project

**Files:**
- Create: `c:\Git\ai-browser\extension\manifest.json`
- Create: `c:\Git\ai-browser\extension\background.js`
- Create: `c:\Git\ai-browser\extension\content.js`
- Create: `c:\Git\ai-browser\extension\popup.html`
- Create: `c:\Git\ai-browser\extension\popup.js`
- Create: `c:\Git\ai-browser\native-host\package.json`
- Create: `c:\Git\ai-browser\native-host\tsconfig.json`
- Create: `c:\Git\ai-browser\native-host\src\index.ts`
- Create: `c:\Git\ai-browser\native-host\src\native-messaging.ts`
- Create: `c:\Git\ai-browser\native-host\install.bat`

- [x] **Step 1: Create directory structure and all scaffold files**
- [x] **Step 2: Write manifest.json** — MV3, permissions for `debugger`, `tabs`, `cookies`, `scripting`, `nativeMessaging`, `storage`, host permissions for `<all_urls>`
- [x] **Step 3: Write native-host/package.json** — Dependencies: `@modelcontextprotocol/sdk`, `uuid`
- [x] **Step 4: Write native-host/tsconfig.json** — Target ES2022, module NodeNext
- [x] **Step 5: Write install.bat** — Registers the native messaging host in Windows registry

---

### Task 2: Implement Native Messaging Protocol

**Files:**
- Create: `c:\Git\ai-browser\native-host\src\native-messaging.ts`
- Modify: `c:\Git\ai-browser\native-host\src\index.ts`

The Native Messaging protocol uses a 4-byte length prefix (uint32, little-endian) followed by JSON UTF-8 data.

- [x] **Step 1: Write NativeMessaging class** — Handles reading/writing length-prefixed JSON messages from stdin/stdout
- [x] **Step 2: Write the test** — Verify message encoding/decoding works
- [x] **Step 3: Run test to verify it fails** — No implementation yet
- [x] **Step 4: Write minimal implementation** — `readMessage()` reads 4 bytes + JSON, `writeMessage()` writes 4-byte length + JSON
- [x] **Step 5: Run test to verify it passes**

---

### Task 3: Implement MCP Server (Native Host)

**Files:**
- Modify: `c:\Git\ai-browser\native-host\src\index.ts`

The native host IS the MCP server. It:
1. Connects to Cline via stdio (MCP protocol)
2. Connects to the extension via Native Messaging
3. Translates MCP tool calls → Native Messaging messages → extension executes them

- [x] **Step 1: Write MCP server skeleton** — Server class with tool registration
- [x] **Step 2: Register `browser_fetch` tool** — Input schema: url (string), options (object with method, headers, body optional)
- [x] **Step 3: Register `browser_navigate` tool** — Input schema: url (string)
- [x] **Step 4: Register `browser_snapshot` tool** — Input schema: none
- [x] **Step 5: Register `browser_evaluate` tool** — Input schema: code (string)
- [x] **Step 6: Register `browser_get_cookies` tool** — Input schema: url (string)
- [x] **Step 7: Register `browser_screenshot` tool** — Input schema: none
- [x] **Step 8: Register `browser_click` tool** — Input schema: target (string)
- [x] **Step 9: Register `browser_type` tool** — Input schema: target (string), text (string), submit (boolean optional)
- [x] **Step 10: Register `browser_extract` tool** — Input schema: selector (string)
- [x] **Step 11: Register `browser_scroll` tool** — Input schema: x (number), y (number)
- [x] **Step 12: Register `browser_wait` tool** — Input schema: ms (number)
- [x] **Step 13: Implement tool call routing** — Each tool call sends a message to the extension via NativeMessaging and waits for response
- [x] **Step 14: Build and compile** — `npm run build`

---

### Task 4: Implement Chrome Extension Background Service Worker

**Files:**
- Modify: `c:\Git\ai-browser\extension\background.js`

The service worker:
1. Connects to the native host via `chrome.runtime.connectNative()`
2. Listens for incoming messages (tool calls)
3. Routes each tool call to the appropriate handler
4. Sends results back

- [x] **Step 1: Write Native Messaging connection** — `chrome.runtime.connectNative('com.ai.browser.native')`
- [x] **Step 2: Implement message router** — Parse incoming messages, dispatch to handlers
- [x] **Step 3: Implement `browser_fetch` handler (Approach C: try page context first, fall back to hidden tab)**
  - First try: Use `chrome.debugger` to attach to the dedicated tab, call `fetch()` via `Runtime.evaluate`
  - Fallback: Navigate the dedicated tab to the URL, capture response via `Network.responseReceived`
- [x] **Step 4: Implement `browser_navigate` handler** — `chrome.tabs.update(dedicatedTabId, { url })`
- [x] **Step 5: Implement `browser_snapshot` handler** — Inject content script, get `document.body.innerText` or accessibility tree
- [x] **Step 6: Implement `browser_evaluate` handler** — Use `chrome.debugger` to call `Runtime.evaluate` in page context
- [x] **Step 7: Implement `browser_get_cookies` handler** — `chrome.cookies.getAll({ url })`
- [x] **Step 8: Implement `browser_screenshot` handler** — `chrome.tabs.captureVisibleTab()`
- [x] **Step 9: Implement `browser_click` handler** — Inject content script, `document.querySelector(target).click()`
- [x] **Step 10: Implement `browser_type` handler** — Inject content script, set value + dispatch events
- [x] **Step 11: Implement `browser_extract` handler** — Inject content script, `document.querySelectorAll(selector)`
- [x] **Step 12: Implement `browser_scroll` handler** — Inject content script, `window.scrollBy(x, y)`
- [x] **Step 13: Implement `browser_wait` handler** — `setTimeout` promise
- [x] **Step 14: Implement dedicated tab management** — Create a hidden tab on startup, reuse it for all operations

---

### Task 5: Implement Content Script

**Files:**
- Modify: `c:\Git\ai-browser\extension\content.js`

The content script handles DOM-level operations that can't be done from the service worker.

- [x] **Step 1: Implement message listener** — Listen for `chrome.runtime.onMessage` from background
- [x] **Step 2: Implement `getSnapshot`** — Return page text content and structure
- [x] **Step 3: Implement `clickElement`** — Find element by selector/text, click it
- [x] **Step 4: Implement `typeText`** — Find element, set value, dispatch input events
- [x] **Step 5: Implement `extractData`** — Query DOM with CSS selector, return text/attributes
- [x] **Step 6: Implement `scrollPage`** — Scroll by delta or to position
- [x] **Step 7: Implement `getPageInfo`** — Return URL, title, meta tags

---

### Task 6: Implement Popup UI

**Files:**
- Modify: `c:\Git\ai-browser\extension\popup.html`
- Modify: `c:\Git\ai-browser\extension\popup.js`

- [x] **Step 1: Write popup.html** — Show connection status, dedicated tab URL, recent activity log
- [x] **Step 2: Write popup.js** — Connect to background script, display status, allow manual control

---

### Task 7: Install and Configure

- [x] **Step 1: Build the native host** — `cd native-host && npm install && npm run build`
- [x] **Step 2: Register native messaging host** — Created manifest at `%LOCALAPPDATA%\Google\Chrome\User Data\NativeMessagingHosts\com.ai.browser.native.json`
- [ ] **Step 3: Load the extension in Chrome** — chrome://extensions → Load unpacked → select extension folder
- [x] **Step 4: Add MCP server to cline_mcp_settings.json** — Added `ai-browser` entry pointing to `native-host/build/index.js`
- [ ] **Step 5: Verify connection** — Check popup shows "Connected", test `browser_navigate`

---

### Task 8: Test Against Targets

- [ ] **Step 1: Test `browser_fetch` against indeed.com** — Try fetching job search results
- [ ] **Step 2: Test `browser_fetch` against walmart.com** — Try fetching product data
- [ ] **Step 3: Test `browser_navigate` + `browser_snapshot` against both sites**
- [ ] **Step 4: Debug any blocks** — Check what the anti-bot system sees, adjust approach
- [ ] **Step 5: Test with Cline** — Verify the MCP tools work end-to-end from Cline

---

### Task 9: Polish and Document

- [x] **Step 1: Write README.md** — Setup instructions, architecture overview, tool reference
- [x] **Step 2: Add error handling** — Timeouts, retries, connection lost recovery
- [x] **Step 3: Add logging** — Console logging for debugging
- [x] **Step 4: Handle edge cases** — Tab crashes, service worker restart, network errors
