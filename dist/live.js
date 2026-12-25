/**
 * The live view: what `hostedit` shows on its own in a terminal.
 *
 * Everything here is a plain function of the state, so it's tested without a
 * terminal. Nothing is written from here either: the result is a list of
 * switches, which goes through the same steps as any other change.
 */
import * as document from "./document.js";

import * as entries from "./entries.js";
import { CliError } from "./errors.js";

import { draw,          } from "./view.js";

/** Drawing more than this on every key would be slow, and nobody scrolls that far. */
const MOST_ROWS = 1000;
















/** The lines to switch, as "+12" for on and "-15" for off. */
export const switches = (s       )           => s.doc.lines.flatMap((l, i) => (l.kind === s.original.lines[i] .kind ? [] : [`${l.kind === "entry" ? "+" : "-"}${i + 1}`]));

/** Turns one line on or off, with all the rules that "enable" and "disable" have. */
export function flip(doc     , line        , on         , isProtected                           )      {
  const l = doc.lines[line - 1];
  if (l?.kind !== "entry" && l?.kind !== "disabled") throw new CliError(`Line ${line} isn't an entry.`);
  if (on) return entries.enable(doc, line - 1);
  const name = l.hosts.find((h) => isProtected(h.toLowerCase()));
  if (name) throw new CliError(`${document.printable(name)} is a name this computer relies on, so it stays on.`);
  return entries.disable(doc, line - 1);
}

export function start(doc     , rows                    )        {
  const state        = { rows, doc, original: doc, filter: "", at: null, message: "", leaving: false, done: null };
  return { ...state, at: visible(state)[0]?.line ?? null };
}

/** The entries that match the filter, in the order they're drawn in. */
export function visible(s       )            {
  const wanted = s.filter.toLowerCase();
  const group = (r     )         => (r.project !== null ? `p ${r.project}` : r.profile !== null ? `g ${r.profile}` : "");
  const found            = [];
  for (const r of s.rows) {
    if (found.length >= MOST_ROWS) break;
    if (!wanted || [r.ip, r.pointsTo, r.note, r.alias ?? "", r.profile ?? "", r.project ?? "", ...r.hosts].some((t) => t.toLowerCase().includes(wanted))) found.push(r);
  }
  const order = [...new Set(["", ...found.map(group)])];
  // By how it was at first, so that an entry doesn't jump away when it's switched.
  const rank = new Map(found.map((r) => [r, order.indexOf(group(r)) * 2 + Number(r.status === "disabled")]));
  return found.sort((a, b) => rank.get(a)  - rank.get(b) );
}

export function press(s       , key     , page        , isProtected                           )        {
  const next = (change                )        => ({ ...s, message: "", leaving: false, ...change });
  const shown = visible(s);
  const here = shown.findIndex((r) => r.line === s.at);
  const go = (to        )        => next({ at: shown[Math.max(0, Math.min(shown.length - 1, to))]?.line ?? null });
  const search = (filter        )        => {
    const changed = next({ filter });
    const found = visible(changed);
    return { ...changed, at: found.some((r) => r.line === s.at) ? s.at : (found[0]?.line ?? null) };
  };
  if (key.ctrl) return key.name === "c" || key.name === "d" ? next({ done: "quit" }) : s;
  switch (key.name) {
    case "up":
      return go(here - 1);
    case "down":
      return go(here + 1);
    case "pageup":
      return go(here - page);
    case "pagedown":
      return go(here + page);
    case "home":
      return go(0);
    case "end":
      return go(shown.length - 1);
    case "backspace":
      return search([...s.filter].slice(0, -1).join(""));
    case "escape":
      if (s.filter !== "") return search("");
      if (switches(s).length > 0 && !s.leaving) return next({ leaving: true, message: "Press Esc again to leave without saving, or Enter to save." });
      return next({ done: "quit" });
    case "return":
    case "enter":
      return switches(s).length > 0 ? next({ done: "save" }) : next({ message: "Nothing to save yet. Space turns an entry on or off." });
    case "space": {
      const line = s.doc.lines[(s.at ?? 0) - 1];
      if (s.at === null || !line) return s;
      try {
        const doc = flip(s.doc, s.at, line.kind === "disabled", isProtected);
        return doc === s.doc ? next({ message: "Another line has the same entry on already." }) : next({ doc });
      } catch (e) {
        if (!(e instanceof CliError)) throw e;
        return next({ message: e.message.split("\n")[0]  });
      }
    }
  }
  if (key.text && !key.meta && !/[\x00-\x1f\x7f-\x9f]/.test(key.text)) return search(s.filter + key.text);
  return s;
}

const plural = (n        , word        )         => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The whole screen, never more lines than it has. */
export function screen(s       , path        , size                                   , now      , paint       )           {
  const { width, height } = size;
  const cut = (text        , most = width)         => (text.length > most ? `${text.slice(0, Math.max(0, most - 1))}…` : text);
  const rows = visible(s);
  const changed = switches(s).length;
  const shown = rows.map((r)      => {
    const kind = s.doc.lines[r.line - 1] .kind;
    return kind === s.original.lines[r.line - 1] .kind ? r : { ...r, change: kind === "entry" ? "on" : "off" };
  });

  const title = `hostedit  ${path}`;
  const head = [paint("bold", cut(title)), cut(s.filter === "" ? "Type to filter" : `Filter: ${s.filter}▌  ${plural(rows.length, "match").replace("matchs", "matches")}`)];
  if (s.filter === "") head[1] = paint("dim", head[1] );
  const keys = `↑↓ move   Space on/off   Enter save${changed > 0 ? ` ${plural(changed, "change")}` : ""}   Esc ${s.filter === "" ? "leave" : "clear the filter"}`;
  const foot = [s.message === "" ? paint("dim", cut(keys)) : paint("yellow", cut(s.message))];
  const room = Math.max(1, height - head.length - foot.length);

  const here = rows.findIndex((r) => r.line === s.at);
  if (rows.length === 0) return [...head, cut(s.filter === "" ? "There are no entries yet." : "Nothing matches."), ...foot].slice(0, height);
  // Two columns on the left are for the cursor.
  const drawn = draw(shown, width - 2, now, paint);
  const lines = drawn?.lines ?? shown.map((r) => cut(`${r.change ? "→" : r.status === "disabled" ? "○" : "●"} ${r.hosts.join(" ")}`, width - 2));
  const spans = drawn?.spans ?? shown.map((_, i) => [i, i + 1]         );
  const fixed = drawn && room > 8 ? drawn.head : 0;
  const [from, to] = spans[here] ?? [0, 0];
  const marked = lines.map((line, i) => (i >= from && i < to ? `${i === from ? "►" : " "} ${paint("selected", line)}` : `  ${line}`));
  const body = marked.slice(fixed);
  const space = room - fixed;
  // The cursor is kept in the middle, except near either end.
  const top = Math.max(0, Math.min(body.length - space, Math.floor((from + to) / 2) - fixed - Math.floor(space / 2)));
  return [...head, ...marked.slice(0, fixed), ...body.slice(top, top + space), ...foot].slice(0, height);
}
