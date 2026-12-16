import { resolve } from "node:path";
import {
  routeFrameStubs,
  type ExtensionSession,
} from "../extension-loader";
import { SwLogCapture } from "../log-bridge";
import { FIXTURE_BASE } from "./helpers";

/** Lazily-launched shared extension session (workers:1 → one per runner). */
interface World {
  session: ExtensionSession;
  capture: SwLogCapture;
}

let worldPromise: Promise<World> | null = null;

export function getWorld(): Promise<World> {
  worldPromise ??= (async () => {
    const session = await launchSession();
    const capture = new SwLogCapture();
    capture.attach(session.worker);
    return { session, capture };
  })();
  return worldPromise;
}

/** Drops the cached session so the next getWorld() relaunches the extension. */
export function resetWorld(): void {
  worldPromise = null;
}

async function launchSession(): Promise<ExtensionSession> {
  const { launchWithExtension } = await import("../extension-loader");
  const session = await launchWithExtension(
    resolve(process.cwd(), "../dist/chrome"),
  );
  routeFrameStubs(session.context);
  return session;
}

export async function resetHarness(world: World): Promise<void> {
  await fetch("http://127.0.0.1:8080/harness/reset", { method: "POST" });
  await world.capture.reset();
}

export function fixtureUrl(path: string, params?: Record<string, string>): string {
  const url = new URL(`${FIXTURE_BASE}/${path}`);
  for (const [key, value] of Object.entries(params ?? {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}
