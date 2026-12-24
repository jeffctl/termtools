# termtools

Small tools for the browser that look like terminal programs. Each tool is one HTML file: download it, open it from disk, and it runs with no install and no server. Opened that way, no tool makes a request of its own.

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

## Edge Hash

`edgehash.html` looks up the hash Microsoft publishes for an Edge installer or updater file. The Microsoft Edge update service lists each file of a version with its size and its SHA256, and it writes that hash in Base64. The tool builds the address of the list from a file name and turns the answer into hashes in hex, the form that logs and tickets use.

What it does:

- Reads the file name out of any text it is in (the name alone, a path, a command line or a whole log event) and sets the name of the product and the version from it. Both can also be set by hand
- Shows the address of the file list, copies it, and opens it in a new tab
- Lists each file of the answer with its size and its SHA256 as 64 lowercase hex characters, with a copy button beside each, and marks the row of the file that was named
- Shows the answer as it came, indented for reading, when asked for it, and copies it character for character
- Decodes one Sha256 value pasted alone
- Reads a copy that is not whole JSON, such as one with line numbers in it, by its labels, and says that it did
- Says when a value is not Base64 or is not 32 bytes long

How the answer gets to it:

- By paste. Opened as a page, from disk or from a web address, it does not ask the service. The service sends no Access-Control-Allow-Origin header, so a browser hands a page nothing of its answer. Press open, copy all of the tab that opens, close it and paste into the answer box
- By its bookmark. Copy bookmark gives one line to save as a bookmark, once. Pressed in the tab that open made, it loads the page into that tab. There the service is the origin of the page, so the page asks the service itself: the result is there with no paste, and every later get asks again. The bookmark is handed out only when the page was opened from a web address. Pressed in a tab of any other site, it loads the page without that right, and the page asks nothing

What it does not do:

- It sends nothing but that one question: a plain GET of a file list, with no cookie, and only when it is live in a tab of the service. The Content-Security-Policy tag in the file names one host, msedge.api.cdp.microsoft.com, and the only address the tool can build is a file list there
- It keeps nothing, and it never turns pasted or fetched text into markup

## Use

Download the file of a tool and open it in Edge or Chrome. Both tools are written for those two browsers and were tested in headless Chrome.

- Paste Diff: paste the two texts and press compare
- Edge Hash: paste a file name and press open. In the tab that opens, press the bookmark. Without the bookmark, press Ctrl+A and Ctrl+C there, close the tab, and press Ctrl+V in the answer box

## The look

The terminal look is [WebTUI](https://github.com/webtui/webtui) with its Catppuccin Mocha theme, in the first of these fonts the machine has: JetBrains Mono, Cascadia Mono, Consolas, SF Mono, Menlo. The library and the theme are inlined, so a tool stays one file. The style block of a tool has three parts:

- From WEBTUI-BEGIN to WEBTUI-END: the library and the theme as published
- From SHELL-BEGIN to SHELL-END: what every tool here shares, which is the font, the colors, the top line, boxes with captions on their borders, the command line, the bracketed buttons, the fields and the focus marks
- After that: the rules of the one tool

A new tool starts as a copy of the first two parts.

## Tests

The tests are plain Node scripts with no packages. They ran on Node 26 and use its built-in fetch and WebSocket. The engine test of Paste Diff also calls git, and the live test of Edge Hash calls openssl. The browser tests start the chrome-headless-shell that Puppeteer downloads to `~/.cache/puppeteer`, never the Chrome you browse with.

```
node tests/engine_test.mjs
node tests/browser_test.mjs
node tests/fuzz_test.mjs
node tests/clipboard_roundtrip.mjs
node tests/file_drop.mjs
node tests/static_check.mjs
node tests/broken_copies.mjs "$(mktemp -d)"
node tests/edgehash_engine.mjs
node tests/edgehash_browser.mjs
node tests/edgehash_live.mjs
node tests/edgehash_static.mjs
node tests/edgehash_broken.mjs "$(mktemp -d)"
```

- engine_test runs the diff engine alone, against cases written by hand, against git on generated pairs, and on generated text with comments put in and taken out again
- browser_test uses the page in a real browser: clicks, typing, files, every copy button, the layout at four window widths and the keyboard
- fuzz_test pushes 600 random pairs with random options through the page and checks that nothing throws, no line is lost and the picture matches the table
- clipboard_roundtrip presses the copy buttons and reads the clipboard of the test browser back. It first shows that the test browser cannot see the system clipboard, and writes nothing if it can
- file_drop drops two files on the boxes
- static_check reads the file as text: plain ASCII, no outside address, no call that stores or sends, and the WebTUI block untouched
- broken_copies breaks copies of the page in known ways and checks that each one fails its test
- edgehash_engine runs the part of Edge Hash that reads and decodes, alone: file names, addresses, the bookmark, Base64 against node on 25,000 values, and answers of the service kept in edgehash_fixture as it gave them
- edgehash_browser uses Edge Hash as a page opened from disk, in a real browser started so that it can find no outside host
- edgehash_live plays the service and a web host on 127.0.0.1, presses the bookmark in a tab of that stand-in and checks what the page asks and shows. It calls openssl for a throwaway certificate
- edgehash_static and edgehash_broken are for Edge Hash what static_check and broken_copies are for Paste Diff

## Credits

- [WebTUI](https://github.com/webtui/webtui), MIT License
- [Catppuccin](https://github.com/catppuccin/catppuccin), MIT License

Both license texts are in THIRD_PARTY_NOTICES.md.
