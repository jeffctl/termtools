# termtools

Small tools for the browser that look like terminal programs. Each tool is one HTML file: download it, open it from disk, and it runs with no install, no server and no network.

![Paste Diff comparing two versions of a search](docs/pastediff.png)

## Paste Diff

`pastediff.html` compares two pieces of text and shows the result so that a reader who never uses a diff tool can follow it. The two versions sit side by side, each line carries the word changed, removed or added, and the exact characters that differ are in a darker shade.

It was written for places with no version control, where a change still has to be shown in a ticket. The result leaves the page as:

- A picture to paste into the ticket, drawn in light colors so it reads on a white page
- Markdown
- Jira wiki markup
- Plain text

What it does:

- Takes text pasted into the two boxes, a file opened from disk, or a file dropped on a box
- Wraps a long line inside its box on the screen only. The text is compared as it was pasted, with no line break added
- Sets lines that were replaced side by side: a removed line and the added line beside it share one row, marked removed and added, so the table has no empty half rows where text was rewritten
- Reads a file as UTF-8, as UTF-16 when it starts with a byte order mark, and as Windows-1252 when its bytes are not UTF-8
- Turns away a file over 25 MB or one with NUL bytes, and says why
- Names a difference in line endings or in the byte order mark in a note, and never counts it as a changed line
- Says when two lines differ only in spacing or in characters that cannot be seen, and draws those characters as tags such as [TAB] and [NBSP]
- Can ignore spacing and letter case, and can show a few unchanged lines around each change, none, or every line
- Can leave comments out of the comparison and the result: Splunk comments in three backticks and the comment macro, XML comments in a dashboard, or lines that start with # or //. The line numbers stay those of the pasted text
- Compares on Ctrl+Enter

What it does not do:

- It sends nothing. A Content-Security-Policy tag in the file refuses every request to an outside address
- It keeps nothing. No cookie, no browser storage, and a reload empties the page
- It never turns pasted text into markup. Pasted HTML or script is shown as text

## Use

Download `pastediff.html`, open it in Edge or Chrome, paste the two texts and press compare. It is written for those two browsers and was tested in headless Chrome.

## The look

The terminal look is [WebTUI](https://github.com/webtui/webtui) with its Catppuccin Mocha theme, in the first of these fonts the machine has: JetBrains Mono, Cascadia Mono, Consolas, SF Mono, Menlo. The library and the theme are inlined, so a tool stays one file. The style block of a tool has three parts:

- From WEBTUI-BEGIN to WEBTUI-END: the library and the theme as published
- From SHELL-BEGIN to SHELL-END: what every tool here shares, which is the font, the colors, the top line, boxes with captions on their borders, the command line, the bracketed buttons, the fields and the focus marks
- After that: the rules of the one tool

A new tool starts as a copy of the first two parts.

## Tests

The tests are plain Node scripts with no packages. They ran on Node 26 and use its built-in fetch and WebSocket. The engine test also calls git. The browser tests start the chrome-headless-shell that Puppeteer downloads to `~/.cache/puppeteer`, never the Chrome you browse with.

```
node tests/engine_test.mjs
node tests/browser_test.mjs
node tests/fuzz_test.mjs
node tests/clipboard_roundtrip.mjs
node tests/file_drop.mjs
node tests/static_check.mjs
node tests/broken_copies.mjs "$(mktemp -d)"
```

- engine_test runs the diff engine alone, against cases written by hand, against git on generated pairs, and on generated text with comments put in and taken out again
- browser_test uses the page in a real browser: clicks, typing, files, every copy button, the layout at four window widths and the keyboard
- fuzz_test pushes 600 random pairs with random options through the page and checks that nothing throws, no line is lost and the picture matches the table
- clipboard_roundtrip presses the copy buttons and reads the clipboard of the test browser back. It first shows that the test browser cannot see the system clipboard, and writes nothing if it can
- file_drop drops two files on the boxes
- static_check reads the file as text: plain ASCII, no outside address, no call that stores or sends, and the WebTUI block untouched
- broken_copies breaks copies of the page in known ways and checks that each one fails its test

## Credits

- [WebTUI](https://github.com/webtui/webtui), MIT License
- [Catppuccin](https://github.com/catppuccin/catppuccin), MIT License

Both license texts are in THIRD_PARTY_NOTICES.md.
