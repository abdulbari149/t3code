#!/usr/bin/env node
// Posts a markdown file to a Discord or Slack incoming webhook.
// Usage: node fork/notify.mjs <webhook-url> <file.md>
import * as NodeFS from "node:fs";

const [url, file] = process.argv.slice(2);
if (!url || !file) {
  console.error("usage: node fork/notify.mjs <webhook-url> <file.md>");
  process.exit(1);
}

const markdown = NodeFS.readFileSync(file, "utf8").trim();
const isSlack = new URL(url).hostname.endsWith("slack.com");

// Discord caps a message at 2000 characters; Slack's practical limit is far higher.
const limit = isSlack ? 3500 : 1900;
const chunks = [];
let current = "";
for (const line of markdown.split("\n")) {
  if (current && current.length + line.length + 1 > limit) {
    chunks.push(current);
    current = "";
  }
  current = current ? `${current}\n${line}` : line.slice(0, limit);
}
if (current) chunks.push(current);

const toSlack = (text) =>
  text
    .replace(/\[([^\]]+)\]\(<?([^)>]+)>?\)/g, "<$2|$1>")
    .replace(/^#+ (.*)$/gm, "*$1*")
    .replace(/\*\*([^*]+)\*\*/g, "*$1*");

for (const chunk of chunks) {
  const body = isSlack
    ? { text: toSlack(chunk) }
    : { content: chunk, allowed_mentions: { parse: [] } };
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    console.error(`webhook failed: ${response.status} ${await response.text()}`);
    process.exit(1);
  }
}
console.error(`[fork-sync] posted ${chunks.length} message(s)`);
