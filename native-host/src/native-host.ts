#!/usr/bin/env node

/**
 * AI Browser - Native Messaging Host (Edge-side)
 *
 * This is the process that Edge launches when the extension calls
 * chrome.runtime.connectNative('com.ai.browser.native').
 *
 * It acts as a bidirectional relay:
 *   stdin (Native Msg) -> TCP -> MCP Server
 *   MCP Server -> TCP -> stdout (Native Msg)
 *
 * This separation allows the MCP server to run as a long-lived process
 * (started by Cline) while this host is ephemeral (started by Edge).
 */

import * as net from 'node:net';
import { stdin, stdout, exit } from 'node:process';

const MCP_HOST = '127.0.0.1';
const MCP_PORT = 51995;
const RECONNECT_DELAY = 500;
const MAX_RECONNECT_ATTEMPTS = 20;

// ============================================================
// Native Messaging Protocol (stdin/stdout)
// ============================================================

const MESSAGE_HEADER_SIZE = 4;

function readNativeMessage(): Promise<object | null> {
  return new Promise((resolve, reject) => {
    const header = Buffer.alloc(MESSAGE_HEADER_SIZE);
    let bytesRead = 0;

    const readHeader = () => {
      if (bytesRead < MESSAGE_HEADER_SIZE) {
        const chunk = stdin.read(MESSAGE_HEADER_SIZE - bytesRead);
        if (chunk === null) {
          stdin.once('readable', readHeader);
          return;
        }
        chunk.copy(header, bytesRead);
        bytesRead += chunk.length;
        if (bytesRead < MESSAGE_HEADER_SIZE) {
          stdin.once('readable', readHeader);
          return;
        }
      }
      readBody();
    };

    const readBody = () => {
      const messageLength = header.readUInt32LE(0);
      if (messageLength === 0) {
        resolve(null);
        return;
      }
      if (messageLength > 10 * 1024 * 1024) {
        reject(new Error(`Message too large: ${messageLength} bytes`));
        return;
      }
      const body = Buffer.alloc(messageLength);
      let bodyBytesRead = 0;
      const readBodyChunk = () => {
        if (bodyBytesRead < messageLength) {
          const chunk = stdin.read(messageLength - bodyBytesRead);
          if (chunk === null) {
            stdin.once('readable', readBodyChunk);
            return;
          }
          chunk.copy(body, bodyBytesRead);
          bodyBytesRead += chunk.length;
          if (bodyBytesRead < messageLength) {
            stdin.once('readable', readBodyChunk);
            return;
          }
        }
        try {
          const message = JSON.parse(body.toString('utf-8'));
          resolve(message);
        } catch (error) {
          reject(new Error(`Failed to parse JSON message: ${error}`));
        }
      };
      readBodyChunk();
    };
    readHeader();
  });
}

function writeNativeMessage(message: object): void {
  const json = JSON.stringify(message);
  const jsonBuffer = Buffer.from(json, 'utf-8');
  const header = Buffer.alloc(MESSAGE_HEADER_SIZE);
  header.writeUInt32LE(jsonBuffer.length, 0);
  const fullMessage = Buffer.concat([header, jsonBuffer]);
  stdout.write(fullMessage);
}

// ============================================================
// TCP Length-Prefixed Protocol (same format as native messaging)
// ============================================================

function readTcpMessage(socket: net.Socket): Promise<object | null> {
  return new Promise((resolve, reject) => {
    const header = Buffer.alloc(MESSAGE_HEADER_SIZE);
    let bytesRead = 0;

    const readHeader = () => {
      if (bytesRead < MESSAGE_HEADER_SIZE) {
        const chunk = socket.read(MESSAGE_HEADER_SIZE - bytesRead);
        if (chunk === null) {
          socket.once('readable', readHeader);
          return;
        }
        chunk.copy(header, bytesRead);
        bytesRead += chunk.length;
        if (bytesRead < MESSAGE_HEADER_SIZE) {
          socket.once('readable', readHeader);
          return;
        }
      }
      readBody();
    };

    const readBody = () => {
      const messageLength = header.readUInt32LE(0);
      if (messageLength === 0) {
        resolve(null);
        return;
      }
      if (messageLength > 10 * 1024 * 1024) {
        reject(new Error(`Message too large: ${messageLength} bytes`));
        return;
      }
      const body = Buffer.alloc(messageLength);
      let bodyBytesRead = 0;
      const readBodyChunk = () => {
        if (bodyBytesRead < messageLength) {
          const chunk = socket.read(messageLength - bodyBytesRead);
          if (chunk === null) {
            socket.once('readable', readBodyChunk);
            return;
          }
          chunk.copy(body, bodyBytesRead);
          bodyBytesRead += chunk.length;
          if (bodyBytesRead < messageLength) {
            socket.once('readable', readBodyChunk);
            return;
          }
        }
        try {
          const message = JSON.parse(body.toString('utf-8'));
          resolve(message);
        } catch (error) {
          reject(new Error(`Failed to parse JSON message: ${error}`));
        }
      };
      readBodyChunk();
    };
    readHeader();
  });
}

function writeTcpMessage(socket: net.Socket, message: object): void {
  const json = JSON.stringify(message);
  const buf = Buffer.from(json, 'utf-8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(buf.length, 0);
  socket.write(Buffer.concat([lenBuf, buf]));
}

// ============================================================
// Main
// ============================================================

async function main() {
  console.error('[AI Browser Native Host] Started');

  let socket: net.Socket | null = null;
  let reconnectAttempts = 0;
  let shouldReconnect = true;

  // Connect to MCP server
  async function connect(): Promise<net.Socket> {
    while (shouldReconnect && reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
      try {
        const sock = new net.Socket();
        await new Promise<void>((resolve, reject) => {
          sock.once('connect', resolve);
          sock.once('error', reject);
          sock.connect(MCP_PORT, MCP_HOST);
        });
        console.error('[AI Browser Native Host] Connected to MCP server');
        reconnectAttempts = 0;
        return sock;
      } catch (err: any) {
        reconnectAttempts++;
        console.error(`[AI Browser Native Host] Connection attempt ${reconnectAttempts} failed: ${err.message}`);
        await new Promise(r => setTimeout(r, RECONNECT_DELAY));
      }
    }
    throw new Error('Failed to connect to MCP server');
  }

  try {
    socket = await connect();

    // Forward messages from stdin (extension) -> TCP (MCP server)
    // AND from TCP (MCP server) -> stdout (extension)
    // This is a bidirectional relay

    // Forward stdin -> TCP
    const forwardStdinToTcp = async () => {
      while (true) {
        const message = await readNativeMessage();
        if (message === null) {
          console.error('[AI Browser Native Host] EOF from extension');
          break;
        }
        if (socket && !socket.destroyed) {
          writeTcpMessage(socket, message);
        }
      }
    };

    // Forward TCP -> stdout
    const forwardTcpToStdout = async () => {
      while (true) {
        if (!socket || socket.destroyed) break;
        const message = await readTcpMessage(socket);
        if (message === null) break;
        writeNativeMessage(message);
      }
    };

    // Run both directions concurrently
    await Promise.race([
      forwardStdinToTcp(),
      forwardTcpToStdout(),
    ]);

  } catch (error: any) {
    console.error(`[AI Browser Native Host] Fatal error: ${error.message}`);
  }

  if (socket && !socket.destroyed) {
    socket.end();
  }
  exit(0);
}

main();
