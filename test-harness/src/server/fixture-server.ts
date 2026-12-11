import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { createServer, type Server } from "node:http";

/**
 * SYNTHETIC TEST INFRASTRUCTURE — serves the fixture corpus from
 * test-harness/src/fixtures over 127.0.0.1:4173. No external requests.
 */

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

const fixtureRoot = resolve(process.cwd(), "src/fixtures");

function safePath(pathname: string): string | null {
  const relative = decodeURIComponent(pathname).replace(/^\/+/, "");
  const full = normalize(join(fixtureRoot, relative));
  if (!full.startsWith(fixtureRoot)) {
    return null;
  }
  return full;
}

export function createFixtureServer(port = 4173): Server {
  return createServer(async (request, response) => {
    const pathname = new URL(
      request.url ?? "/",
      "http://127.0.0.1",
    ).pathname;

    if (pathname === "/health") {
      response.writeHead(200).end("ok");
      return;
    }

    const file = safePath(pathname);
    if (file === null) {
      response.writeHead(403).end("forbidden");
      return;
    }

    try {
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type": MIME_TYPES[extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end("not found");
    }
  }).listen(port, "127.0.0.1");
}
