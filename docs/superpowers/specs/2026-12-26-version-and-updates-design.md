# The version comes from the release, and the popup tells about a new one

Status: approved on 2026-12-26.

## Why

The version was raised by hand in `extension/manifest.json`, and a release failed if somebody forgot it. Who installed the extension from
the zip file was never told about a new version.

## Approaches

1. **The Release workflow finds the number and writes it only into the packages.** Nothing is committed. **Chosen.**
2. **The workflow commits the raised number to `main`.** It would need the right to write to `main`, and each release would add a commit.
3. **By hand, as before.** Easy to forget.

## The number

`scripts/next-version.mjs` takes the first of these that fits:

1. The commit has a version tag already: that version, for example to send it to the store later.
2. There is a draft that is newer than the last published release: its number. The draft is brought up to date.
3. The highest published version, raised in the part that was chosen when the workflow was started: `patch` (as given), `minor` or `major`.

`scripts/package.sh` writes `VERSION` into the packages. The manifest in the repository says `dev` and never changes for a release.

## The check for a new version

- When the popup opens, at most once a day, it asks GitHub for the latest release of this public repository, without cookies.
  Drafts do not count. It asks the page `releases/latest`, not the interface of GitHub, which takes only 60 questions an hour from an address.
- If that is newer, the popup shows one line with a link to the release. It cannot install it.
- If GitHub does not answer, nothing is shown.
- Not in a copy of the repository (`dev`), and not if it came from the Chrome Web Store: the browser updates that one.
- No new permission.
