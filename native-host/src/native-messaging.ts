#!/usr/bin/env node

/**
 * Native Messaging Protocol Implementation
 *
 * Chrome Native Messaging uses a simple length-prefixed JSON format:
 * - 4 bytes: message length (uint32, little-endian)
 * - N bytes: JSON UTF-8 encoded message
 *
 * This module handles reading from stdin and writing to stdout
 * using this protocol.
 */

import { stdin, stdout } from 'node:process';

const MESSAGE_HEADER_SIZE = 4;

/**
 * Read a single message from stdin using the Native Messaging protocol.
 * Returns null if stdin is closed (EOF).
 */
export async function readMessage(): Promise<object | null> {
  return new Promise((resolve, reject) => {
    const header = Buffer.alloc(MESSAGE_HEADER_SIZE);
    let bytesRead = 0;

    // Read the 4-byte length header
    const readHeader = () => {
      if (bytesRead < MESSAGE_HEADER_SIZE) {
        const chunk = stdin.read(MESSAGE_HEADER_SIZE - bytesRead);
        if (chunk === null) {
          // Wait for more data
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
        // Max 10MB message size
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

/**
 * Write a message to stdout using the Native Messaging protocol.
 */
export function writeMessage(message: object): void {
  const json = JSON.stringify(message);
  const jsonBuffer = Buffer.from(json, 'utf-8');
  const header = Buffer.alloc(MESSAGE_HEADER_SIZE);

  header.writeUInt32LE(jsonBuffer.length, 0);

  // Write header + body atomically
  const fullMessage = Buffer.concat([header, jsonBuffer]);
  stdout.write(fullMessage);
}

/**
 * Check if stdin is still open (the native host is still connected).
 */
export function isConnected(): boolean {
  return !stdin.destroyed && stdin.readable;
}
