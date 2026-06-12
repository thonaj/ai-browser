# AI Browser

**Make HTTP requests indistinguishable from a real human user.**

A Chrome Extension + Native Messaging MCP server that lets AI agents browse the web using the browser's real networking stack — TLS, HTTP/2, cookies, JS engine, and all. Zero detectable automation footprint.

## Why?

Many websites block automated traffic using anti-bot systems. While these systems claim to prevent "abuse," they also block legitimate use cases like:

- **Price comparison** — Comparing prices across shopping sites
- **Job searching** — Aggregating listings from job boards
- **Research** — Collecting publicly available information
- **Accessibility** — Helping users who can't browse manually

The philosophy: **If a human can access it with a browser, an automation should be able to access it the same way.** This project doesn't hack or steal — it simply uses the same browser APIs that every real user does.

## How It Works

```
┌─────────────────────────────────────────────────────────┐
│                      Cline (AI Agent)                    │
│  Calls MCP tools like browser_fetch, browser_navigate    │
└──────────────────────┬──────────────────────────────────┘
                       │ stdio (MCP protocol)
┌──────────────────────▼──────────────────────────────────┐
│              Native Host (Node.js MCP Server)            │
│  C:\Git\ai-browser\native-host\build\index.js            │
│  Translates MCP tool calls → Native Messaging messages   │
└──────────────────────┬──────────────────────────────────┘
                       │ Native Messaging (stdin/stdout)
┌──────────────────────▼──────────────────────────────────┐
│           Chrome Extension (background.js)               │
│  Uses chrome.debugger, chrome.tabs, chrome.cookies       │
│  to execute requests in a real browser context           │
└──────────────────────┬──────────────────────────────────┘
                       │ chrome.debugger API
┌──────────────────────▼──────────────────────────────────┐
│              Dedicated Browser Tab (hidden)              │
│  Real TLS, real HTTP/2, real cookies, real JS engine     │
│  ─── Indistinguishable from a human user ───            │
└─────────────────────────────────────────────────────────┘
```

### Key Insight: `chrome.debugger`

The Chrome Extension uses the `chrome.debugger` API — the **same protocol Chrome DevTools uses**. This means:

- **Real TLS stack** — Uses the browser's own TLS implementation, not Node.js or Python
- **Real HTTP/2** — Supports HTTP/2 multiplexing, HPACK compression, server push
- **Real header ordering** — Headers are sent in the exact order the browser sends them
- **Real cookie jar** — Uses the browser's cookie store, including HttpOnly, SameSite, Secure
- **Real JS engine** — JavaScript executes in V8, the same engine that runs on real user's machines
- **Real fingerprint** — The browser's real User-Agent, Accept-Language, and other headers

## Tools

| Tool | Description |
|------|-------------|
| `browser_fetch` | Make an HTTP request using the browser's native `fetch()` API. Returns status, headers, and body. |
| `browser_navigate` | Navigate the dedicated tab to a URL. Waits for full page load. |
| `browser_snapshot` | Get the current page content as structured text (headings, links, meta). |
| `browser_evaluate` | Execute JavaScript in the page context. Full access to DOM and APIs. |
| `browser_get_cookies` | Get all cookies for a domain from the browser's real cookie jar. |
| `browser_screenshot` | Take a PNG screenshot of the current tab. |
| `browser_click` | Click an element by text, CSS selector, placeholder, aria-label, or name. |
| `browser_type` | Type text into an input field. Optionally submit the form. |
| `browser_extract` | Extract data from the page using a CSS selector. Returns text, HTML, attributes. |
| `browser_scroll` | Scroll the page by a specified number of pixels. |
| `browser_wait` | Wait for a specified number of milliseconds. |

## Installation

### Prerequisites

- Google Chrome (or Chromium-based browser)
- Node.js 18+
- Cline (VS Code extension)

### Step 1: Build the Native Host

```powershell
cd C:\Git\ai-browser\native-host
npm install
npm run build
```

### Step 2: Register the Native Messaging Host

The native messaging host manifest is already installed at:
```
%LOCALAPPDATA%\Google\Chrome\User Data\NativeMessagingHosts\com.ai.browser.native.json
```

After loading the extension, update the `allowed_origins` in that file with the actual extension ID from `chrome://extensions`.

### Step 3: Load the Extension in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode** (toggle in top-right)
3. Click **Load unpacked**
4. Select the `C:\Git\ai-browser\extension` folder
5. Note the extension ID (looks like `abcdefghijklmnopqrstuvwxyzabcdef`)
6. Update `%LOCALAPPDATA%\Google\Chrome\User Data\NativeMessagingHosts\com.ai.browser.native.json`:
   - Replace `chrome-extension://ai-browser-extension-id/` with `chrome-extension://<your-actual-id>/`
7. Restart Chrome

### Step 4: Configure Cline

The MCP server is already added to your Cline settings at:
```
%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\settings\cline_mcp_settings.json
```

If not, add:
```json
"ai-browser": {
  "command": "node",
  "args": [
    "C:\\Git\\ai-browser\\native-host\\build\\index.js"
  ],
  "disabled": false,
  "autoApprove": [
    "browser_fetch",
    "browser_navigate",
    "browser_snapshot",
    "browser_evaluate",
    "browser_get_cookies",
    "browser_screenshot",
    "browser_click",
    "browser_type",
    "browser_extract",
    "browser_scroll",
    "browser_wait"
  ]
}
```

### Step 5: Verify

1. Restart VS Code / Cline
2. The extension should create a hidden tab and connect to the native host
3. Open the extension popup to see connection status
4. Try: `browser_navigate` to `https://httpbin.org/get`

## Architecture Details

### Why Not Just Use fetch() from Node.js?

Node.js `fetch()` (or Python `requests`, `curl`, etc.) is easily detectable because:
- **TLS fingerprint** — Node.js/OpenSSL has a distinct TLS handshake pattern
- **HTTP/2 settings** — Different from browsers
- **Header order** — Browsers send headers in a specific order
- **Missing headers** — No `Sec-Fetch-*`, `Accept`, `Accept-Language`, etc.
- **Cookie handling** — Doesn't support HttpOnly cookies, SameSite properly
- **JS execution** — No JavaScript execution means no challenge-solving

### Why Not Use Puppeteer/Playwright?

Puppeteer and Playwright are detectable because:
- **`navigator.webdriver`** — Set to `true` (even with stealth plugins, detectable)
- **CDP-specific behavior** — Deviations from real browser behavior
- **Plugin fingerprints** — Stealth plugins can be detected
- **Performance characteristics** — Different timing patterns

### Why This Approach Is Different

The `chrome.debugger` API is the **same protocol Chrome DevTools uses**. There's no "automation layer" between the code and the browser — it's the browser itself making the requests. The extension runs as a first-class citizen in Chrome, indistinguishable from any other extension.

## Project Structure

```
c:\Git\ai-browser\
├── extension\                    # Chrome Extension
│   ├── manifest.json             # MV3 manifest
│   ├── background.js             # Service worker (core logic)
│   ├── content.js                # Content script (DOM operations)
│   ├── popup.html                # Popup UI
│   └── popup.js                  # Popup logic
├── native-host\                  # Native Messaging Host (MCP Server)
│   ├── package.json
│   ├── tsconfig.json
│   ├── install.bat               # Windows registration script
│   ├── src\
│   │   ├── index.ts              # MCP server entry point
│   │   └── native-messaging.ts   # Native Messaging protocol
│   └── build\                    # Compiled output
├── docs\superpowers\
│   ├── specs\                    # Design documents
│   └── plans\                    # Implementation plans
└── README.md
```

## License

MIT
