export function dedupeAdjacentLabels(labels: string[]): string[] {
  const result: string[] = [];
  for (const label of labels) {
    const value = label.trim();
    if (!value) continue;
    const previous = result.at(-1);
    if (previous && previous.toLowerCase() === value.toLowerCase()) continue;
    result.push(value);
  }
  return result;
}
