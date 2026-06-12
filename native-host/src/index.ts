#!/usr/bin/env node

/**
 * AI Browser - MCP Server
 *
 * This is the bridge between Cline (MCP client via stdio) and the
 * Chrome Extension (via Native Messaging through a TCP socket).
 *
 * It registers MCP tools that the extension implements using the
 * browser's native APIs (chrome.debugger, chrome.tabs, etc.),
 * making all HTTP requests indistinguishable from a real user.
 *
 * Architecture:
 *   Cline (stdio) <-> MCP Server (this process) <-> TCP socket <-> Native Host (Edge-launched) <-> Edge Extension
 *
 * The MCP server listens on a local TCP socket for connections from
 * the native messaging host (which Edge launches when the extension
 * calls connectNative).
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import * as net from 'node:net';

// ============================================================
// Configuration
// ============================================================

const EXTENSION_PORT = 51995; // Must match native-host.ts

// ============================================================
// Type Definitions
// ============================================================

interface FetchArgs {
  url: string;
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  };
}

interface NavigateArgs {
  url: string;
}

interface EvaluateArgs {
  code: string;
}

interface ClickArgs {
  target: string;
}

interface TypeArgs {
  target: string;
  text: string;
  submit?: boolean;
}

interface ExtractArgs {
  selector: string;
}

interface ScrollArgs {
  x: number;
  y: number;
}

interface WaitArgs {
  ms: number;
}

interface CookiesArgs {
  url: string;
}

interface ScreenshotArgs {
  filename?: string;
}

// ============================================================
// Extension Connection Manager
// ============================================================

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const pendingRequests = new Map<string, PendingRequest>();
let requestIdCounter = 0;

function generateRequestId(): string {
  return `req_${++requestIdCounter}_${Date.now()}`;
}

const REQUEST_TIMEOUT = 60000; // 60 seconds

class ExtensionConnection {
  private server: net.Server | null = null;
  private socket: net.Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private connected = false;

  /**
   * Start listening for extension connections on the TCP socket.
   */
  start(): void {
    this.server = net.createServer((socket) => {
      console.error('[AI Browser] Extension connected via TCP');
      this.socket = socket;
      this.connected = true;
      this.buffer = Buffer.alloc(0);

      socket.on('data', (data) => {
        this.buffer = Buffer.concat([this.buffer, data]);
        this.processBuffer();
      });

      socket.on('close', () => {
        console.error('[AI Browser] Extension disconnected');
        this.connected = false;
        this.socket = null;

        // Reject all pending requests
        for (const [id, pending] of pendingRequests) {
          clearTimeout(pending.timer);
          pending.reject(new Error('Extension disconnected'));
          pendingRequests.delete(id);
        }
      });

      socket.on('error', (err) => {
        console.error(`[AI Browser] Extension socket error: ${err}`);
      });
    });

    this.server.listen(EXTENSION_PORT, '127.0.0.1', () => {
      console.error(`[AI Browser] Listening for extension on 127.0.0.1:${EXTENSION_PORT}`);
    });

    this.server.on('error', (err) => {
      console.error(`[AI Browser] Server error: ${err}`);
    });
  }

  /**
   * Process buffered data, extracting length-prefixed JSON messages.
   */
  private processBuffer(): void {
    while (this.buffer.length >= 4) {
      const messageLength = this.buffer.readUInt32LE(0);

      if (this.buffer.length < 4 + messageLength) {
        break; // Wait for more data
      }

      const json = this.buffer.toString('utf-8', 4, 4 + messageLength);
      this.buffer = this.buffer.slice(4 + messageLength);

      try {
        const message = JSON.parse(json);
        this.handleMessage(message);
      } catch (error) {
        console.error(`[AI Browser] Failed to parse extension message: ${error}`);
      }
    }
  }

  /**
   * Handle a message received from the extension.
   */
  private handleMessage(message: any): void {
    if (message.type === 'response' || message.type === 'error') {
      const pending = pendingRequests.get(message.id);
      if (pending) {
        clearTimeout(pending.timer);
        pendingRequests.delete(message.id);
        if (message.type === 'error') {
          pending.reject(new Error(message.error || 'Unknown error'));
        } else {
          pending.resolve(message.result);
        }
      }
    } else if (message.type === 'ready') {
      console.error('[AI Browser] Extension ready');
    } else if (message.type === 'log') {
      console.error(`[AI Browser Extension] ${message.level || 'info'}: ${message.message}`);
    }
  }

  /**
   * Send a request to the extension and wait for the response.
   */
  async sendRequest(tool: string, args: any): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.connected || !this.socket) {
        reject(new Error('Extension is not connected'));
        return;
      }

      const id = generateRequestId();
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new Error(`Request timed out after ${REQUEST_TIMEOUT}ms: ${tool}`));
      }, REQUEST_TIMEOUT);

      pendingRequests.set(id, { resolve, reject, timer });

      const message = {
        type: 'request',
        id,
        tool,
        args,
      };

      try {
        const json = JSON.stringify(message);
        const buf = Buffer.from(json, 'utf-8');
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32LE(buf.length, 0);
        this.socket.write(Buffer.concat([lenBuf, buf]));
      } catch (error) {
        clearTimeout(timer);
        pendingRequests.delete(id);
        reject(new Error(`Failed to send message to extension: ${error}`));
      }
    });
  }

  /**
   * Check if the extension is currently connected.
   */
  isConnected(): boolean {
    return this.connected && this.socket !== null && !this.socket.destroyed;
  }

  /**
   * Stop the server.
   */
  stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    this.connected = false;
  }
}

// ============================================================
// MCP Server
// ============================================================

class AIBrowserServer {
  private server: Server;
  private extension: ExtensionConnection;

  constructor() {
    this.extension = new ExtensionConnection();

    this.server = new Server(
      {
        name: 'ai-browser',
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupToolHandlers();

    this.server.onerror = (error) => console.error('[MCP Error]', error);

    process.on('SIGINT', async () => {
      this.extension.stop();
      await this.server.close();
      process.exit(0);
    });

    process.on('SIGTERM', async () => {
      this.extension.stop();
      await this.server.close();
      process.exit(0);
    });
  }

  private setupToolHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'browser_fetch',
          description: `Make an HTTP request using the browser's native fetch() API. 
            The request uses the real browser's TLS stack, HTTP/2 settings, header ordering, 
            and cookie jar — making it indistinguishable from a human user.
            
            First tries to execute fetch() in the context of the current page (to use existing 
            session/cookies), then falls back to navigating a hidden tab.
            
            Returns the response status, headers, and body.`,
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The URL to fetch',
              },
              options: {
                type: 'object',
                properties: {
                  method: {
                    type: 'string',
                    description: 'HTTP method (GET, POST, PUT, DELETE, etc.)',
                    default: 'GET',
                  },
                  headers: {
                    type: 'object',
                    description: 'HTTP headers to include',
                    additionalProperties: { type: 'string' },
                  },
                  body: {
                    type: 'string',
                    description: 'Request body (for POST/PUT requests)',
                  },
                },
                description: 'Optional fetch options',
              },
            },
            required: ['url'],
          },
        },
        {
          name: 'browser_navigate',
          description: 'Navigate the dedicated browser tab to a URL. Waits for the page to fully load.',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The URL to navigate to',
              },
            },
            required: ['url'],
          },
        },
        {
          name: 'browser_snapshot',
          description: 'Get the current page content as a structured snapshot including text, headings, links, and meta tags.',
          inputSchema: {
            type: 'object',
            properties: {},
          },
        },
        {
          name: 'browser_evaluate',
          description: 'Execute JavaScript code in the context of the current page. The code runs as if it were executed in the browser console.',
          inputSchema: {
            type: 'object',
            properties: {
              code: {
                type: 'string',
                description: 'JavaScript code to execute in the page context',
              },
            },
            required: ['code'],
          },
        },
        {
          name: 'browser_get_cookies',
          description: 'Get all cookies for a specific domain. Uses the browser\'s real cookie jar.',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'The URL/domain to get cookies for',
              },
            },
            required: ['url'],
          },
        },
        {
          name: 'browser_screenshot',
          description: 'Take a screenshot of the current browser tab.',
          inputSchema: {
            type: 'object',
            properties: {
              filename: {
                type: 'string',
                description: 'Optional filename to save the screenshot to',
              },
            },
          },
        },
        {
          name: 'browser_click',
          description: 'Click on an element in the page. Can find elements by text content, CSS selector, placeholder, aria-label, or name attribute.',
          inputSchema: {
            type: 'object',
            properties: {
              target: {
                type: 'string',
                description: 'Text content, CSS selector, placeholder, aria-label, or name to identify the element',
              },
            },
            required: ['target'],
          },
        },
        {
          name: 'browser_type',
          description: 'Type text into an input field or contenteditable element.',
          inputSchema: {
            type: 'object',
            properties: {
              target: {
                type: 'string',
                description: 'Text content, CSS selector, placeholder, aria-label, or name to identify the element',
              },
              text: {
                type: 'string',
                description: 'Text to type into the element',
              },
              submit: {
                type: 'boolean',
                description: 'Whether to press Enter after typing (default: false)',
              },
            },
            required: ['target', 'text'],
          },
        },
        {
          name: 'browser_extract',
          description: 'Extract data from the page using a CSS selector. Returns matching elements with their text, HTML, attributes, and more.',
          inputSchema: {
            type: 'object',
            properties: {
              selector: {
                type: 'string',
                description: 'CSS selector to find elements (e.g., ".product-title", "#search-results div")',
              },
            },
            required: ['selector'],
          },
        },
        {
          name: 'browser_scroll',
          description: 'Scroll the page by a specified number of pixels.',
          inputSchema: {
            type: 'object',
            properties: {
              x: {
                type: 'number',
                description: 'Pixels to scroll horizontally',
              },
              y: {
                type: 'number',
                description: 'Pixels to scroll vertically',
              },
            },
            required: ['x', 'y'],
          },
        },
        {
          name: 'browser_wait',
          description: 'Wait for a specified number of milliseconds before continuing.',
          inputSchema: {
            type: 'object',
            properties: {
              ms: {
                type: 'number',
                description: 'Time to wait in milliseconds',
                minimum: 0,
                maximum: 300000,
              },
            },
            required: ['ms'],
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      try {
        switch (name) {
          case 'browser_fetch':
            return await this.handleFetch(args as unknown as FetchArgs);
          case 'browser_navigate':
            return await this.handleNavigate(args as unknown as NavigateArgs);
          case 'browser_snapshot':
            return await this.handleSnapshot();
          case 'browser_evaluate':
            return await this.handleEvaluate(args as unknown as EvaluateArgs);
          case 'browser_get_cookies':
            return await this.handleGetCookies(args as unknown as CookiesArgs);
          case 'browser_screenshot':
            return await this.handleScreenshot(args as unknown as ScreenshotArgs);
          case 'browser_click':
            return await this.handleClick(args as unknown as ClickArgs);
          case 'browser_type':
            return await this.handleType(args as unknown as TypeArgs);
          case 'browser_extract':
            return await this.handleExtract(args as unknown as ExtractArgs);
          case 'browser_scroll':
            return await this.handleScroll(args as unknown as ScrollArgs);
          case 'browser_wait':
            return await this.handleWait(args as unknown as WaitArgs);
          default:
            throw new McpError(
              ErrorCode.MethodNotFound,
              `Unknown tool: ${name}`
            );
        }
      } catch (error: any) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    });
  }

  private async ensureExtensionConnected(): Promise<void> {
    if (!this.extension.isConnected()) {
      throw new Error(
        'Extension is not connected. Make sure Edge is running and the AI Browser extension is loaded.'
      );
    }
  }

  private async handleFetch(args: FetchArgs) {
    if (!args?.url) {
      throw new McpError(ErrorCode.InvalidParams, 'url is required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_fetch', {
      url: args.url,
      options: args.options || {},
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleNavigate(args: NavigateArgs) {
    if (!args?.url) {
      throw new McpError(ErrorCode.InvalidParams, 'url is required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_navigate', {
      url: args.url,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleSnapshot() {
    await this.ensureExtensionConnected();
    const result = await this.extension.sendRequest('browser_snapshot', {});
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleEvaluate(args: EvaluateArgs) {
    if (!args?.code) {
      throw new McpError(ErrorCode.InvalidParams, 'code is required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_evaluate', {
      code: args.code,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleGetCookies(args: CookiesArgs) {
    if (!args?.url) {
      throw new McpError(ErrorCode.InvalidParams, 'url is required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_get_cookies', {
      url: args.url,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleScreenshot(args: ScreenshotArgs) {
    await this.ensureExtensionConnected();
    const result = await this.extension.sendRequest('browser_screenshot', {
      filename: args?.filename,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleClick(args: ClickArgs) {
    if (!args?.target) {
      throw new McpError(ErrorCode.InvalidParams, 'target is required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_click', {
      target: args.target,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleType(args: TypeArgs) {
    if (!args?.target || !args?.text) {
      throw new McpError(ErrorCode.InvalidParams, 'target and text are required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_type', {
      target: args.target,
      text: args.text,
      submit: args.submit || false,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleExtract(args: ExtractArgs) {
    if (!args?.selector) {
      throw new McpError(ErrorCode.InvalidParams, 'selector is required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_extract', {
      selector: args.selector,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleScroll(args: ScrollArgs) {
    if (args?.x === undefined || args?.y === undefined) {
      throw new McpError(ErrorCode.InvalidParams, 'x and y are required');
    }
    await this.ensureExtensionConnected();

    const result = await this.extension.sendRequest('browser_scroll', {
      x: args.x,
      y: args.y,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleWait(args: WaitArgs) {
    const ms = args?.ms || 1000;
    await new Promise((f) => setTimeout(f, ms));
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ waited: ms }),
        },
      ],
    };
  }

  async run() {
    // Start listening for extension connections
    this.extension.start();

    // Connect to Cline via stdio (MCP protocol)
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error('[AI Browser] MCP server running on stdio');
  }
}

// ============================================================
// Main
// ============================================================

const server = new AIBrowserServer();
server.run().catch((error) => {
  console.error(`[AI Browser] Fatal error: ${error}`);
  process.exit(1);
});
