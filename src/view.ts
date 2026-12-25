/** How the entries look in a terminal: what each column says, and in which color. */
import { sayLeft, sayWhen } from "./times.ts";
import { table, type Cell, type Column, type Paint, type Section, type Table } from "./table.ts";
import type { destination } from "./validate.ts";

export type Row = {
  status: "active" | "disabled" | "problem";
  hosts: readonly string[];
  alias: string | null;
  ip: string;
  pointsTo: ReturnType<typeof destination>;
  since: Date | null;
  until: Date | null;
  note: string;
  profile: string | null;
  project: string | null;
  /** Set in the live view when it's about to be switched. */
  change?: "on" | "off";
};

type Style = Parameters<Paint>[0];

/** Only signs that the older Windows console has too. */
const PLACES: Record<Row["pointsTo"], [sign: string, style: Style]> = {
  "this computer": ["⌂", "green"],
  "local network": ["↔", "blue"],
  internet: ["►", "magenta"],
  blocked: ["■", "red"],
};

const NOTHING = "–";

/** The entries as a table with a part for each profile and project, or null when the terminal is too narrow. */
export function draw(rows: readonly Row[], width: number, now: Date, paint: Paint): Table | null {
  const cells = (r: Row): Cell[] => {
    const off = r.status === "disabled";
    const expired = r.until !== null && r.until <= now;
    /** What's off is dimmed as a whole, so that what counts stands out. */
    const tone = (...styles: Style[]) => (t: string) => (off ? paint("dim", t) : styles.reduce((text, s) => paint(s, text), t));
    const cell = (text: string, ...styles: Style[]): Cell => (text === "" ? { text: NOTHING, paint: (t) => paint("dim", t) } : { text, paint: tone(...styles) });
    const [sign, place] = PLACES[r.pointsTo];
    const status: Cell = r.change
      ? { text: `→ ${r.change}`, paint: (t) => paint("bold", paint("yellow", t)) }
      : off
      ? { text: "○ off", paint: (t) => paint("dim", t) }
      : expired
        ? { text: "▲ expired", paint: (t) => paint("bold", paint("red", t)) }
        : r.status === "problem"
          ? { text: "▲ problem", paint: (t) => paint("bold", paint("yellow", t)) }
          : { text: "● on", paint: (t) => paint("bold", paint("green", t)) };
    const left = r.until === null ? "" : off ? (expired ? "ended" : "") : sayLeft(r.until, now);
    const soon = r.until !== null && r.until.getTime() - now.getTime() < 60 * 60_000;
    return [
      status,
      cell(r.hosts.join("\n"), "bold"),
      cell(r.alias ?? "", "cyan"),
      cell(r.ip, place),
      cell(`${sign} ${r.pointsTo}`, place),
      cell(r.since && !off ? sayWhen(r.since, now) : ""),
      cell(left, ...(expired ? (["bold", "red"] as const) : soon ? (["yellow"] as const) : [])),
      cell(r.note, "italic"),
    ];
  };
  // Other columns give way before a host name of a usual length is cut in two.
  const longest = rows.reduce((max, r) => r.hosts.reduce((n, h) => Math.max(n, h.length), max), 0);
  // The higher the number, the sooner a column goes when there's no room. The address keeps the color of where it leads.
  const columns: Column[] = [
    { title: "Status" },
    { title: "Host", min: Math.max(14, Math.min(longest, 28)) },
    { title: "Alias", min: 6, drop: rows.some((r) => r.alias !== null) ? 1 : 6 },
    { title: "Address" },
    { title: "Points to", drop: 4 },
    { title: "Started at", min: 9, drop: rows.some((r) => r.since !== null) ? 3 : 5 },
    { title: "Expires on", min: 7, drop: rows.some((r) => r.until !== null) ? 2 : 7 },
    { title: "Note", min: 10 },
  ];

  const sections = new Map<string, { title: string; rows: Row[] }>();
  for (const r of rows) {
    const title = r.project !== null ? `Project ${r.project}` : r.profile !== null ? `Profile ${r.profile}` : "Your entries";
    const found = sections.get(title);
    if (found) found.rows.push(r);
    else sections.set(title, { title, rows: [r] });
  }
  // Your own first, and in each part what's in effect comes before what isn't.
  const ordered = [...sections.values()].sort((a, b) => Number(b.title === "Your entries") - Number(a.title === "Your entries"));
  const parts = ordered.map(({ title, rows: own }): Section => {
    const on = own.filter((r) => r.status !== "disabled");
    const sorted = [...on, ...own.filter((r) => r.status === "disabled")].map(cells);
    if (ordered.length === 1 && title === "Your entries") return { rows: sorted };
    const text = `${title}  ${on.length === 0 ? "○ off" : on.length === own.length ? "● on" : `● ${on.length} of ${own.length} on`}`;
    return { heading: { text, paint: (t) => t.replace(title, paint("bold", paint("cyan", title))).replace(/[●○] .*/, (s) => paint(on.length === 0 ? "dim" : "green", s)) }, rows: sorted };
  });
  return table(columns, parts, width, paint);
}
