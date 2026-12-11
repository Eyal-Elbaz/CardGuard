import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getDomain } from "tldts";

const openPhishSource =
  "https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt";

async function fetchDomains(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": "CardGuard blocklist updater" },
  });
  if (!response.ok) {
    throw new Error(`Blocklist download failed (${response.status}): ${url}`);
  }

  const domains = new Set();
  for (const line of (await response.text()).split(/\r?\n/)) {
    const candidate = line.trim();
    if (!candidate || candidate.startsWith("#")) {
      continue;
    }
    try {
      const hostname = new URL(candidate).hostname;
      const domain = getDomain(hostname, { allowPrivateDomains: true });
      if (domain) {
        domains.add(domain.toLowerCase());
      }
    } catch {
      continue;
    }
  }
  if (domains.size === 0) {
    throw new Error(`Blocklist feed contained no valid domains: ${url}`);
  }
  return [...domains].sort();
}

function parseCsvRow(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"' && line[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      cells.push(cell);
      cell = "";
    } else {
      cell += character;
    }
  }
  cells.push(cell);
  return cells;
}

async function fetchUrlhausDomains(authKey) {
  const response = await fetch(
    `https://urlhaus-api.abuse.ch/v2/files/exports/${encodeURIComponent(authKey)}/recent.csv`,
  );
  if (!response.ok) {
    throw new Error(`URLhaus download failed (${response.status})`);
  }
  const domains = new Set();
  for (const line of (await response.text()).split(/\r?\n/)) {
    if (!line || line.startsWith("#")) {
      continue;
    }
    const url = parseCsvRow(line)[2];
    if (url) {
      try {
        const domain = getDomain(new URL(url).hostname, {
          allowPrivateDomains: true,
        });
        if (domain) {
          domains.add(domain.toLowerCase());
        }
      } catch {
        continue;
      }
    }
  }
  if (domains.size === 0) {
    throw new Error("URLhaus feed contained no valid domains");
  }
  return [...domains].sort();
}

const outputPath = resolve("data/blocklist.json");
let previous;
try {
  previous = JSON.parse(await readFile(outputPath, "utf8"));
} catch (error) {
  if (error?.code !== "ENOENT") {
    throw error;
  }
}

const fetchedOpenphish = await fetchDomains(openPhishSource);

// A feed that suddenly drops to a fraction of its previous size is more
// likely a broken or partial download than a real threat-list purge. Keep the
// previous list in that case so a bad download cannot silently shrink the
// bundled blocklist.
function isSuspiciousShrink(next, previousList) {
  return (
    Array.isArray(previousList) &&
    previousList.length > 0 &&
    next.length < previousList.length * 0.5
  );
}

let openphish = fetchedOpenphish;
if (isSuspiciousShrink(openphish, previous?.openphish)) {
  console.warn(
    `OpenPhish feed shrank from ${previous.openphish.length} to ${openphish.length} domains; keeping the previous list.`,
  );
  openphish = previous.openphish;
}

if (!process.env.URLHAUS_AUTH_KEY) {
  console.warn(
    "URLHAUS_AUTH_KEY is not set; preserving the existing URLhaus domain list.",
  );
}
let urlhaus = previous?.urlhaus ?? [];
if (process.env.URLHAUS_AUTH_KEY) {
  try {
    const fetchedUrlhaus = await fetchUrlhausDomains(
      process.env.URLHAUS_AUTH_KEY,
    );
    if (isSuspiciousShrink(fetchedUrlhaus, urlhaus)) {
      console.warn(
        `URLhaus feed shrank from ${urlhaus.length} to ${fetchedUrlhaus.length} domains; keeping the previous list.`,
      );
    } else {
      urlhaus = fetchedUrlhaus;
    }
  } catch (error) {
    console.warn(
      `URLhaus download failed; preserving the existing URLhaus domain list. (${error?.message ?? error})`,
    );
  }
}

const unchanged =
  previous &&
  JSON.stringify(previous.openphish) === JSON.stringify(openphish) &&
  JSON.stringify(previous.urlhaus) === JSON.stringify(urlhaus);
const output = {
  updatedAt: unchanged ? previous.updatedAt : new Date().toISOString(),
  openphish,
  urlhaus,
};
await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`);
