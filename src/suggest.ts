/** Guesses what a mistyped word was meant to be. */

/** Edits between two words, counting two swapped letters as one. */
function distance(a: string, b: string): number {
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      row.push(best);
    }
    rows.push(row);
  }
  return rows[a.length]![b.length]!;
}

/** The closest word, or null when nothing is close enough to be worth asking about. */
export function closest(typed: string, words: readonly string[]): string | null {
  const word = typed.toLowerCase();
  if (word.length < 2 || word.length > 40) return null;
  let found: { word: string; cost: number } | null = null;
  for (const candidate of words) {
    // The start of a word, such as "rem", is as good a hint as one wrong letter.
    const cost = candidate.startsWith(word) ? 1 : distance(word, candidate);
    if (cost <= (word.length < 5 ? 1 : 2) && (!found || cost < found.cost)) found = { word: candidate, cost };
  }
  return found?.word ?? null;
}
