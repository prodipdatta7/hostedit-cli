/** Draws a table that fits the terminal. Long cells wrap, so nothing is cut off. */

export type Paint = (style: "bold" | "dim" | "red" | "green" | "yellow" | "cyan", text: string) => string;

export type Column = {
  title: string;
  /** May be narrowed, by wrapping, down to this width. */
  min?: number;
  /** Left out first when the terminal is narrow. */
  optional?: boolean;
};

export type Cell = { text: string; paint?: (text: string) => string };

const WIDE = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u;

/** How many terminal columns a text takes. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += /[\p{Mn}\p{Me}\p{Cf}]/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
  return width;
}

const pad = (text: string, width: number): string => text + " ".repeat(Math.max(0, width - displayWidth(text)));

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
function fit(columns: Column[], rows: Cell[][], available: number): number[] | null {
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

/** The table as lines of text, or null when the terminal is too narrow for one. */
export function table(columns: Column[], rows: Cell[][], available: number, paint: Paint): string[] | null {
  let widths = fit(columns, rows, available);
  if (!widths) {
    const keep = columns.map((c) => !c.optional);
    columns = columns.filter((_, i) => keep[i]);
    rows = rows.map((r) => r.filter((_, i) => keep[i]));
    widths = fit(columns, rows, available);
    if (!widths) return null;
  }
  const w = widths;
  const bar = paint("dim", "│");
  const rule = (left: string, middle: string, right: string): string =>
    paint("dim", left + w.map((n) => "─".repeat(n + 2)).join(middle) + right);
  const draw = (cells: Cell[]): string[] => {
    const wrapped = cells.map((c, i) => wrap(c.text, w[i]!));
    const height = Math.max(...wrapped.map((l) => l.length));
    return Array.from({ length: height }, (_, y) => {
      const parts = cells.map((c, i) => {
        const text = pad(wrapped[i]![y] ?? "", w[i]!);
        return ` ${c.paint ? c.paint(text) : text} `;
      });
      return bar + parts.join(bar) + bar;
    });
  };
  return [
    rule("┌", "┬", "┐"),
    ...draw(columns.map((c) => ({ text: c.title, paint: (t) => paint("bold", t) }))),
    rule("├", "┼", "┤"),
    ...rows.flatMap(draw),
    rule("└", "┴", "┘"),
  ];
}
