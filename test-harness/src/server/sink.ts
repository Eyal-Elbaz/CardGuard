import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { redactTestPans } from "../assertions/redaction";

/**
 * SYNTHETIC TEST INFRASTRUCTURE — localhost only.
 * Purpose: capture every outbound "exfil attempt" made by fixtures so tests
 * can corroborate extension detections against what actually left the page.
 * Blast radius: none; nothing is forwarded anywhere.
 */

export interface SinkEntry {
  method: string;
  url: string;
  host: string;
  headers: Record<string, string | string[] | undefined>;
  body: string | null;
  channel: string;
  ts: number;
}

const MAX_SINK_BODY_BYTES = 1024 * 1024;

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.byteLength;
    if (size > MAX_SINK_BODY_BYTES) {
      break;
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) {
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface Sink {
  server: Server;
  entries(): SinkEntry[];
  logs(): string[];
  reset(): void;
  close(): Promise<void>;
}

export function createSink(port = 8080): Sink {
  const captured: SinkEntry[] = [];

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);

    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
        "access-control-allow-headers": "*",
      });
      response.end();
      return;
    }

    if (url.pathname === "/harness/logs") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify(
          captured.map((entry) => ({
            ...entry,
            url: redactTestPans(entry.url),
            body: entry.body === null ? null : redactTestPans(entry.body),
          })),
        ),
      );
      return;
    }

    if (url.pathname === "/harness/reset") {
      captured.length = 0;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    const body = await readBody(request);
    captured.push({
      method: request.method ?? "GET",
      url: redactTestPans(request.url ?? "/"),
      host: request.headers.host ?? "",
      headers: request.headers,
      body: body === null ? null : redactTestPans(body),
      channel: request.headers["x-cardguard-channel"] ?? "unknown",
      ts: Date.now(),
    });

    response.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
      "access-control-allow-headers": "*",
    });
    response.end();
  });

  // Minimal WebSocket endpoint so T11 can open a real ws:// connection; the
  // sink accepts the upgrade and discards frames.
  server.on("upgrade", (request, socket) => {
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    captured.push({
      method: "WS",
      url: request.url ?? "/",
      host: request.headers.host ?? "",
      headers: request.headers,
      body: null,
      channel: "websocket",
      ts: Date.now(),
    });
    socket.on("data", () => {
      // Frames are discarded; the capture already recorded the connection.
    });
  });

  server.listen(port, "127.0.0.1");

  return {
    server,
    entries: () => [...captured],
    logs: () => captured.map((entry) => `${entry.method} ${entry.url}`),
    reset: () => {
      captured.length = 0;
    },
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}
