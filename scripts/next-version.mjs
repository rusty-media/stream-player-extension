// Prints the version of the release that is made from this commit. See docs/release.md.
// gh release list --json tagName,isDraft | node scripts/next-version.mjs <patch|minor|major> [tags of this commit]
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";

const PARTS = ["major", "minor", "patch"];
const read = (tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number);
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const highest = (tags) => tags.map(read).filter(Boolean).sort(compare).at(-1);

/** `releases` are those on GitHub, `tags` those of the commit, `part` is what to raise. */
export function nextVersion({ releases, tags = [], part }) {
  const place = PARTS.indexOf(part);
  if (place < 0) throw new Error(`Not a part of a version: ${part}`);
  // This commit is released already, but may still have to go to the store.
  const same = highest(tags);
  if (same) return same.join(".");
  const named = (isDraft) => highest(releases.filter((r) => r.isDraft === isDraft).map((r) => r.tagName));
  const last = named(false) ?? [0, 0, 0];
  const draft = named(true);
  if (draft && compare(draft, last) > 0) return draft.join(".");
  return last.map((n, i) => (i < place ? n : i === place ? n + 1 : 0)).join(".");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [part, ...tags] = process.argv.slice(2);
  console.log(nextVersion({ releases: JSON.parse(await text(process.stdin)), tags, part }));
}
