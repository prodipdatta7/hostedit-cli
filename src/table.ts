/** Draws a table that fits the terminal. Long cells wrap, so nothing is cut off. */

export type Paint = (style: "bold" | "dim" | "italic" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "selected", text: string) => string;

export type Column = {
  title: string;
  /** May be narrowed, by wrapping, down to this width. */
  min?: number;
  /** May be left out when the terminal is narrow, the highest number first. */
  drop?: number;
};

export type Cell = { text: string; paint?: (text: string) => string };
/** Rows that belong together, under a heading as wide as the table. */
export type Section = { heading?: Cell; rows: Cell[][] };

const WIDE = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u;

/** How many terminal columns a text takes. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += /[\p{Mn}\p{Me}\p{Cf}]/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
  return width;
}

export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const joined = line === "" ? word : `${line} ${word}`;
      if (displayWidth(joined) <= width) {
        line = joined;
        continue;
      }
      if (line !== "") lines.push(line);
      line = "";
      for (const char of word) {
        if (displayWidth(line + char) > width) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

const natural = (text: string): number => text.split("\n").reduce((max, line) => Math.max(max, displayWidth(line)), 0);

/** Column widths that fit, or null when even the narrowest table doesn't. */
function fit(columns: Column[], rows: readonly Cell[][], available: number): number[] | null {
  const widths = columns.map((c, i) => rows.reduce((max, r) => Math.max(max, natural(r[i]!.text)), displayWidth(c.title)));
  let excess = widths.reduce((sum, w) => sum + w + 3, 1) - available;
  while (excess > 0) {
    // The rightmost one that can still give, so notes wrap before host names do.
    const i = columns.findLastIndex((c, n) => c.min !== undefined && widths[n]! > c.min);
    if (i === -1) return null;
    widths[i]!--;
    excess--;
  }
  return widths;
}

export type Table = {
  lines: string[];
  /** The titles of the columns left out. */
  hidden: string[];
  /** How many lines the titles take, with the line above them. */
  head: number;
  /** Where each row starts and ends in `lines`. */
  spans: (readonly [from: number, to: number])[];
};

/** The table as lines of text, or null when the terminal is too narrow for one. */
export function table(columns: Column[], sections: readonly Section[], available: number, paint: Paint): Table | null {
  const hidden: string[] = [];
  let keep = columns.map((_, i) => i);
  const pick = (cells: Cell[]): Cell[] => keep.map((i) => cells[i]!);
  const all = sections.flatMap((s) => s.rows);
  let widths = fit(columns, all, available);
  while (!widths) {
    const next = keep.reduce<number | null>((best, i) => ((columns[i]!.drop ?? 0) > (best === null ? 0 : columns[best]!.drop!) ? i : best), null);
    if (next === null) return null;
    hidden.push(columns[next]!.title);
    keep = keep.filter((i) => i !== next);
    widths = fit(keep.map((i) => columns[i]!), all.map(pick), available);
  }
  const w = widths;
  const inside = w.reduce((sum, n) => sum + n + 3, -1);
  const bar = paint("dim", "│");
  const rule = (left: string, middle: string, right: string): string => paint("dim", left + w.map((n) => "─".repeat(n + 2)).join(middle) + right);
  const line = (cells: Cell[], sizes: number[]): string[] => {
    const wrapped = cells.map((c, i) => wrap(c.text, sizes[i]!));
    const height = Math.max(...wrapped.map((l) => l.length));
    return Array.from({ length: height }, (_, y) => {
      const parts = cells.map((c, i) => {
        const text = wrapped[i]![y] ?? "";
        // The spaces stay outside the paint, so that nothing but the text gets a style.
        const space = " ".repeat(Math.max(0, sizes[i]! - displayWidth(text)));
        return ` ${c.paint && text ? c.paint(text) : text}${space} `;
      });
      return bar + parts.join(bar) + bar;
    });
  };
  const lines = [rule("┌", "┬", "┐"), ...line(pick(columns.map((c) => ({ text: c.title, paint: (t) => paint("bold", t) }))), w)];
  const head = lines.length;
  const spans: [number, number][] = [];
  for (const s of sections) {
    if (s.heading) lines.push(rule("├", "┴", "┤"), ...line([s.heading], [inside - 2]), rule("├", "┬", "┤"));
    else lines.push(rule("├", "┼", "┤"));
    for (const row of s.rows) {
      const from = lines.length;
      lines.push(...line(pick(row), w));
      spans.push([from, lines.length]);
    }
  }
  lines.push(rule("└", "┴", "┘"));
  return { lines, hidden, head, spans };
}
