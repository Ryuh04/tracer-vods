# Tracer VODs

A Windows app for browsing Overwatch VODs from a YouTube playlist, plus videos on your own PC, filtered by **player** and **map**.

**[⬇ Download Tracer-VODs.exe](https://github.com/Ryuh04/tracer-vods/releases/latest/download/Tracer-VODs.exe)** (Windows, no install needed)

> The app isn't code-signed, so Windows may say "Windows protected your PC". Click **More info → Run anyway**.

## What it does

- Lists every video in the playlist, sorted newest or oldest first.
- Finds the player and map from each title. Videos without a map in the title are split by their YouTube chapters, and picking a map jumps straight to it.
- Plays videos inside the app, at the highest quality YouTube offers.
- **Edit tags** on any video to fix or add players and maps (with optional start times).
- **Player list** (profile button): the names used to recognise players. It starts from the players on [Liquipedia](https://liquipedia.net/overwatch/Portal:Players) with Tracer as one of their top 3 signature heroes (CC-BY-SA). Add or remove players, and give a player **aliases** (e.g. "kev" for Kevster) that are detected as their main name.
- **Linked folders** (folder button): show `.mp4`, `.m4v`, `.mov`, `.webm` and `.mkv` files from your PC alongside the playlist.
- **Update button** (download icon): turns green when a newer version is released.

Your tag edits, player list changes and linked folders are stored in `%APPDATA%\Tracer VODs`.

## Development

Requires [Node.js](https://nodejs.org) 20+.

```bash
npm install
npm run app        # run the desktop app
npm start          # or: browser version at http://localhost:5180
npm run dist       # build dist/Tracer-VODs.exe
```

Helper scripts:

- `node scripts/fetch-players.mjs` refreshes the player list from Liquipedia (Tracer players only; add `--all` for every player).
- `node scripts/test-matching.mjs "Some Title"` shows which player and map a title gives.

### Releasing an update

1. Raise `"version"` in `package.json` (e.g. `1.0.0` → `1.1.0`).
2. Commit and push.
3. Run `npm run release` (needs the [GitHub CLI](https://cli.github.com), signed in).

Everyone's app then shows a green update button linking to the new download.
