// Publishes a new version:  1) bump "version" in package.json, 2) commit + push,
// 3) npm run release. Builds dist/Tracer-VODs.exe and uploads it as GitHub
// Release v<version>. Running copies of the app then show a green update button.
// Needs the GitHub CLI (gh), signed in to the repo's owner.
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const tag = `v${pkg.version}`;
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

try {
  execSync(`gh release view ${tag}`, { stdio: 'ignore' });
  console.error(`Release ${tag} already exists. Bump "version" in package.json first.`);
  process.exit(1);
} catch {} // not found: good

if (execSync('git status --porcelain').toString().trim()) {
  console.error('There are uncommitted changes. Commit and push them first, so the release matches the code.');
  process.exit(1);
}

run('npx electron-builder --win portable --publish never');
run(`gh release create ${tag} "dist/Tracer-VODs.exe" --title "Tracer VODs ${pkg.version}" --generate-notes`);
console.log(`\nPublished ${tag}. Download link: https://github.com/${pkg.updateRepo}/releases/latest/download/Tracer-VODs.exe`);
