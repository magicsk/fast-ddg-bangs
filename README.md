# Fast DDG Bangs

A browser extension that resolves DuckDuckGo `!bangs` locally for faster
redirects. It works in Chromium browsers and Firefox, on every search you make
on DuckDuckGo, Google, Ecosia, Startpage and any search engine you add. The bang
can be anywhere in the search: `!yt red panda` or `red panda !yt`.

## Install

**Chromium** (Chrome, Brave, Edge, Ardia and others): open the extensions page,
turn on developer mode, choose "Load unpacked" and select this folder.

**Firefox** (and Zen): run `node build-firefox.js`. It creates a zip to sign on
[addons.mozilla.org](https://addons.mozilla.org/developers/). To try it without
signing, load `build/firefox/manifest.json` from `about:debugging`.

## Your own search engines

Open the extension's options and add the address of a results page with `%s` in
place of the search text, for example `https://search.example.com/search?q=%s`.
The browser then asks for access to that site.

## How it stays fast

- The bang list is saved locally and refreshed weekly, when the browser starts.
- Firefox holds the search while the extension looks up the bang, so the search
  engine never receives it.
- Chromium doesn't allow that. There, about 1,000 of the most used bangs are
  redirect rules, which the browser applies by itself on search addresses like
  `/search?q=`. For anything else, such as rarer bangs, the extension opens the
  target as soon as the search starts.

## Development

Run the tests with:

```sh
node test.js
```

This project is a fork of Ethan John Walker's
`duckduckgo-bangs-but-faster-and-for-google` extension. It is distributed
under the MIT License.
