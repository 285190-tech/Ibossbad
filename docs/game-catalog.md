# Game catalog and cover provenance

The built-in catalog lives in `public/games-catalog.js`; its local WebP covers
are in `public/assets/game-covers/`. Keep catalog metadata and cover provenance
in sync when adding, removing, or replacing a game cover.

## Validate changes

Run the normal preflight before opening a pull request:

```bash
npm run check:catalog
```

This verifies catalog fields, local cover paths and WebP files, and source
manifest URLs. It also warns about duplicate image bytes and reports how many
covers have no source record or have a rights status other than `verified`.

For the exact filenames behind those counts, use the machine-readable report:

```bash
node scripts/check-game-catalog.js --json
```

The output includes `missingCoverSourceFiles`,
`sourceRightsUnverifiedFiles`, and `duplicateCoverPairs`. To make provenance
gaps fail the command (for a release-readiness check or when updating the
catalog), add `--strict-provenance`:

```bash
node scripts/check-game-catalog.js --json --strict-provenance
```

Strict mode exits non-zero if any cover has no source record or if any recorded
rights status is not `verified`. This is intentionally separate from the
regular CI preflight: existing catalog entries still have unresolved
provenance and rights review, so CI must not imply that those works are cleared
for redistribution.

## Source manifest

Add one entry to `public/assets/game-covers/sources.json` for each cover. Use the
cover filename as the key and include the game name, a public HTTP(S) source
page, an optional direct source image URL, and a brief factual match note. For
original title-card covers made in this repository, set
`coverOrigin` to `project-created-title-card`; `sourcePage` then identifies the
existing game, and the match note should say that the cover is original
catalog artwork rather than a game screenshot. Set `rightsStatus` to
`unverified` unless the cover's reuse rights have actually been checked and
documented; a source URL only records where an image came from, not whether it
may legally be redistributed. Do not infer permission from a publicly
accessible web page or from the game being available on a mirror. Cover rights
and rights to the game itself are separate.

For example:

```json
{
  "example-game.webp": {
    "game": "Example Game",
    "sourcePage": "https://example.org/game",
    "sourceImage": "https://example.org/game/cover.webp",
    "matchNote": "Title artwork matches the game listing.",
    "rightsStatus": "unverified"
  }
}
```

Update the manifest-level `lastAudited` date when reviewing records. Keep its
`rightsNote` explicit about any unresolved permission checks. The preflight is
not a legal review; unresolved rights must be escalated to the project owner
before making claims that a cover is cleared.
