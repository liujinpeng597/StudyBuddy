import type { Transaction } from "@milkdown/kit/prose/state";

// Map each step's changed interval through the remaining steps of the transaction.
export function changedRanges(tr: Transaction, visit: (from: number, to: number) => void) {
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    map.forEach((_a, _b, from, to) => {
      const start = rest.map(from, -1);
      visit(start, Math.max(start, rest.map(to, 1)));
    });
  });
}
