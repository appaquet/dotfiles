# Docs viewer

## Context

`show-me-serve` chooses the experience from the requested path and whether a browser is opening it as a page. Read this file when the user reviews files through show-me.

## Instructions

### Modes

* `/` and directory URLs return a generated index with ordinary links to files and subdirectories. The index stays an index even when the directory holds `index.html`; link `/index.html` explicitly to open that file.
* A browser opening any file URL gets the reader: the file in a viewer for its type, a left-hand tree of every readable file beneath the serving root, and review comments on every file. Markdown is rendered; HTML and PDF show in a frame; images show inline; text and code show with line numbers; anything else shows its size and type with links to open or download it.
* `?raw=1`, and every request that does not ask for an HTML page (an artifact's CSS, scripts and images, `fetch`, `curl`), returns the file unchanged with its own content type. Link `<file>?raw=1` to open a file outside the reader.
* A code fence whose language is `mermaid` renders as a diagram in the document; every other fence is a code block.

### Code and source

* Fenced code with a known language (` ```rust `, ` ```ts `, ` ```sh `, ...) and text files of a known language (by extension, or by name such as `Dockerfile`) are coloured. Blocks with no language or an unknown one stay plain. Colours load after the text shows, so a very large file or an offline browser shows plain text.
* Markdown and HTML files have a Rendered / Source switch in the header. Source shows the file as coloured text with line numbers. Link `<file>?view=source` to send the user straight to it; Rendered is the default.

### Scope

* The serving root and its subdirectories are the whole review. Choose the smallest directory that covers the documents; every non-protected file beneath it is reachable without authentication.
* Hidden and dependency trees such as `.git`, `.env*`, and `node_modules` are excluded, as are `secrets`, `credentials`, and `keys` directories.
* The reader updates the file list, open file and comments when they change on disk. A number beside a file counts its open comments, including outdated ones and mock picks. Files without open comments have no badge.
* Automatic updates apply to the reader, not a directory index or raw page. Reload after changing only an embedded asset such as a stylesheet.

### Changed files

* When the serving root is inside a `jj` repository, the tree marks each changed file with a letter (A added, M modified, D removed, R renamed) and marks folders holding changes. Outside a `jj` repository there are no marks and no filter.
* "Changed only" limits the tree to changed files. Removed files are listed but cannot be opened; a renamed file shows its previous path on hover.
* The set selector picks the changes shown: Unreviewed (default, agent work not yet reviewed) or Working copy. Paths in hidden or denied folders never appear.
* Changes reflect the last `jj` command: the server never snapshots the working copy, so a file edited since then is missing until some `jj` command runs (`jj status` is enough). Use the refresh control afterwards.

### Links and comments

* File URLs are real URLs. Links to other files beneath the root open in the reader, including links clicked inside a framed HTML artifact; directory links and `?raw=1` links leave it. Heading fragments behave normally.
* Every heading carries a `#` link: clicking it puts that section's fragment in the URL, so a section can be shared or linked from the chat as `<document URL>#<section>`.
* Comments belong to the whole serving root and are keyed by root-relative file paths, so one review spans several files. The server saves them in the root, so they survive restarts and every browser sees them.
* Any file accepts comments. Rendered Markdown takes section and passage comments; code, text and every Source view take passage comments and line comments picked from the line numbers (click or tap a line, shift-click to extend); any file, including images and PDF, takes a whole-file comment through Comment on file in the comments drawer.
* Framed HTML takes section and passage comments in the reader's drawer without an include. The bare page (`?raw=1`) can share those comments if it enables feedback. See `feedback.md` for writing commentable regions, adding choices and enabling bare-page feedback, and `slides.md` for slide-by-slide comments.
* The drawer groups comments as open, outdated, and resolved; clicking a comment opens its place. The drawer marks a comment outdated when its quoted text is gone: for every file, or for an artifact once its page has been viewed.
* Read and resolve the comments with `show-me comments` and `show-me resolve` (see Address review comments in the skill). Copy open in the drawer is a fallback for pasting a review to an agent that cannot reach the root.
