// The fixture both tests use. 25 lines a side, built so that every kind of row shows up once:
// a changed line, a removed line, an added line, a change in spacing only, a straight quote that became a curly one,
// a tab that became four spaces, a line with an emoji, and two lines of markup that must show as text.
// The emoji and the curly quote are written as escapes so this file holds plain ASCII.
const EMOJI = "\u{1F600}";
const CURLY = "\u{2019}";

export const BEFORE_LINES = [
  '`comment("Exclusion review, weekly")`',
  "index=main sourcetype=crowdstrike:events",
  "| search event_simpleName=ProcessRollup2",
  '| eval risk=if(score>80, "high", "low")',
  "| stats count by host, user",
  "| where count > 5",
  "| lookup assets host OUTPUT owner",
  "| table host, user, count, owner",
  "| sort 0 - count",
  "| eval a=1",
  "| eval b=2",
  "| eval c=3",
  "| eval d=4",
  "| eval e=5",
  "| eval f=6",
  "| eval g=7",
  "| eval h=8",
  '| rename owner as "Asset owner"',
  '| eval note="it\'s fine"',
  "\t| fields - _raw",
  `| eval face="status ${EMOJI} ok"`,
  '<img src=x onerror="alert(1)">',
  '<script>document.title="pwned"</script>',
  "| head 100",
  "| eval done=1",
];

export const AFTER_LINES = [
  '`comment("Exclusion review, weekly")`',
  "index=edr sourcetype=crowdstrike:events",
  "| search event_simpleName=ProcessRollup2",
  '| eval risk=if(score>80, "high", "low")',
  "| stats count by host, user",
  "| where count > 5",
  "| table host, user, count, owner",
  "| sort 0 - count",
  "| eval a=1",
  "| eval b=2",
  "| eval c=3",
  "| eval d=4",
  "| eval e=5",
  "| eval f=6",
  "| eval g=7",
  "| eval h=8",
  '| rename owner  as "Asset owner"',
  `| eval note="it${CURLY}s fine"`,
  "    | fields - _raw",
  `| eval face="status ${EMOJI} good"`,
  '<img src=x onerror="alert(2)">',
  '<script>document.title="pwned"</script>',
  "| head 100",
  '| eval extra="new line"',
  "| eval done=1",
];

export const BEFORE = BEFORE_LINES.join("\n") + "\n";
export const AFTER = AFTER_LINES.join("\n") + "\n";

// What the fixture must come out as, written by hand from the two lists above.
export const EXPECT = {
  sentence: "4 changes: 6 lines changed, 1 line added, 1 line removed. 18 lines are the same.",
  // One entry for every row shown with 3 unchanged lines around each change: [word, before line, after line, note].
  // "gap" stands for the row that says how many unchanged lines are left out.
  rows: [
    ["", 1, 1, ""], ["changed", 2, 2, ""], ["", 3, 3, ""], ["", 4, 4, ""], ["", 5, 5, ""], ["", 6, 6, ""],
    ["removed", 7, null, ""], ["", 8, 7, ""], ["", 9, 8, ""], ["", 10, 9, ""],
    ["gap", 4],
    ["", 15, 14, ""], ["", 16, 15, ""], ["", 17, 16, ""],
    ["changed", 18, 17, "spacing only"], ["changed", 19, 18, ""], ["changed", 20, 19, "spacing only"],
    ["changed", 21, 20, ""], ["changed", 22, 21, ""],
    ["", 23, 22, ""], ["", 24, 23, ""], ["added", null, 24, ""], ["", 25, 25, ""],
  ],
  // The exact characters marked on each changed row: [before line, marked on the left, marked on the right].
  marks: [
    [2, ["main"], ["edr"]],
    [18, [" "], ["  "]],
    [19, ["'"], [CURLY]],
    [20, ["[TAB]"], ["    "]],
    [21, ["ok"], ["good"]],
    [22, ["1"], ["2"]],
  ],
};
