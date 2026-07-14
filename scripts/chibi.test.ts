/**
 * What can actually break Chibi, now that it lives outside the Chronicle repo.
 *
 * Run:  npx tsx scripts/chibi.test.ts
 * (Needs Chronicle's node_modules on the path — symlink it here while
 * developing; the server never builds this file, only src/.)
 *
 * None of these are style points. Each one is a way the companion silently
 * renders wrong on somebody else's server, in a way that looks fine on a dev
 * box that still has the old files lying around:
 *
 *   · a '/plugins/chibi/*.png' URL         → invisible sprite (404) everywhere
 *                                            except a server that ships the PNGs
 *   · a Tailwind class in className          → no-op; Tailwind never scans plugin
 *                                            source, and these classes only ever
 *                                            existed because chibi USED to sit
 *                                            inside the app's source tree
 *   · sprites.ts out of sync with sprites/  → you changed the art, shipped the
 *                                            old art
 *   · steps(N) ≠ frames in the sheet         → the loop tears or stutters
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(resolve(root, 'src/index.tsx'), 'utf8');
const sprites = readFileSync(resolve(root, 'src/sprites.ts'), 'utf8');

/** The source minus comments — the header explains the '/plugins/chibi/' trap
 *  by quoting it, and a check that greps for it must not trip over the warning. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : err}`);
  }
}

// ── Self-containment ─────────────────────────────────────────────────────────
check('no sprite is loaded from the host server', () => {
  // The whole point of the extraction. A plugin gets compiled to one JS module
  // and nothing else — it cannot serve files, so any absolute asset path is a
  // bet that the HOST happens to ship it.
  assert.doesNotMatch(code, /['"(]\/plugins\//, 'src/index.tsx still points at a host-served asset');
  assert.doesNotMatch(code, /url\(['"]?\/(?!\/)/, 'src/index.tsx has an absolute url() into the host');
});

check('styling does not depend on the host stylesheet', () => {
  // Every className must be one this plugin defines itself. Tailwind utilities
  // resolve only if the app itself uses them somewhere; `w-32` and `bottom-8`
  // resolved for years purely because chibi lived under the app's source tree.
  const classNames = [...code.matchAll(/className=["']([^"']+)["']/g)].flatMap((m) => m[1].split(/\s+/));
  const foreign = classNames.filter((c) => c && !c.startsWith('chibi-'));
  assert.deepEqual(foreign, [], `these classes come from the host, not this plugin: ${foreign.join(', ')}`);
});

// ── Sprites ──────────────────────────────────────────────────────────────────
check('every sprite is inlined as real PNG bytes', () => {
  for (const name of ['IDLE', 'ATTACK', 'DIALOGUE', 'BOOK']) {
    const match = sprites.match(new RegExp(`export const ${name} = '(data:image/png;base64,[^']+)'`));
    assert.ok(match, `${name} is missing from src/sprites.ts`);
    const b64 = match![1].split(',')[1];
    assert.ok(b64.length > 1000, `${name} is suspiciously small (${b64.length} chars)`);
    // A truncated data URI still *looks* like one; check it decodes to a PNG.
    const bytes = Buffer.from(b64, 'base64');
    assert.equal(bytes.subarray(1, 4).toString('ascii'), 'PNG', `${name} does not decode to a PNG`);
  }
});

check('src/sprites.ts matches the PNGs in sprites/', () => {
  // Catches the classic: swap the art, forget to run scripts/build-sprites.sh,
  // ship the old sprite sheet. Regenerating must be a no-op.
  const regenerated = execFileSync('bash', ['-c', `
    for f in sprites/*.png; do
      n=$(basename "$f" .png | tr '[:lower:]' '[:upper:]')
      printf "export const %s = 'data:image/png;base64,%s';\\n\\n" "$n" "$(base64 -w0 "$f")"
    done`], { cwd: root, maxBuffer: 32 * 1024 * 1024 }).toString();
  const stripComments = (s: string) => s.split('\n').filter((l) => !l.startsWith('//')).join('\n').trim();
  assert.equal(
    stripComments(sprites),
    stripComments(regenerated),
    'src/sprites.ts is stale — run ./scripts/build-sprites.sh',
  );
});

// ── Animation ────────────────────────────────────────────────────────────────
check('each keyframe walks a whole number of frames', () => {
  // background-position runs from 0 to -(frames × cell). If steps(N) disagrees
  // with that distance, the sheet is sampled between cells and the sprite tears.
  const cells: Record<string, number> = { 'chibi-idle': 128, 'chibi-attack': 128, 'chibi-talking': 128, 'chibi-book': 64 };
  for (const [anim, cell] of Object.entries(cells)) {
    const kf = code.match(new RegExp(`@keyframes ${anim}\\b[\\s\\S]*?to\\s*{\\s*background-position:\\s*-(\\d+)px`));
    assert.ok(kf, `@keyframes ${anim} not found`);
    const distance = Number(kf![1]);
    const uses = [...code.matchAll(new RegExp(`animation:\\s*${anim} [^;]*steps\\((\\d+)\\)`, 'g'))];
    assert.ok(uses.length > 0, `nothing uses @keyframes ${anim}`);
    for (const use of uses) {
      const steps = Number(use[1]);
      assert.equal(
        distance,
        steps * cell,
        `${anim}: steps(${steps}) × ${cell}px = ${steps * cell}px, but the keyframe travels ${distance}px`,
      );
    }
  }
});

check('the companion stops animating under prefers-reduced-motion', () => {
  // A looping sprite pinned to the corner of the screen is precisely the motion
  // that setting exists to stop.
  assert.match(code, /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,160}animation:\s*none/);
});

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
