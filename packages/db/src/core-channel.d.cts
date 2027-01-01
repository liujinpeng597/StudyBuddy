import type { Readable, Writable } from "node:stream";
export function openChannel(kind: "tree" | "similarity" | "index" | "links" | "rrf" | "vector" | "keywords" | "scan" | "markdown" | "search" | "watch" | "relations" | "graph" | "vault-graph" | "import" | "history" | "cache-stats" | "performance", arg?: string): {
  stdin: Writable;
  stdout: Readable;
  closed: AbortController;
  stop: () => void;
};
