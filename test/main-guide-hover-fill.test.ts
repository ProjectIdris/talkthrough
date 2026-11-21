import assert from 'node:assert/strict';
import test from 'node:test';
import { createGuide } from '../src/main/guide.ts';
import type { Frame } from '../src/main/guide.ts';
import type { Step } from '../src/scene/index.ts';
import { GRID_COLS, GRID_ROWS } from '../src/shared/screen-diff.ts';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const sizes = [{ w: 100, h: 40 }, { w: 140, h: 40 }, { w: 160, h: 60 }];

for (const size of sizes) {
  test(`button ${size.w}x${size.h} hover fill alone leaves guide waiting`, async () => {
    const target = { x: 400, y: 100, ...size };
    const before: Frame = {
      screenshot: { mime: 'image/png', base64: 'fixture', width: 1920, height: 1080 },
      grid: { cols: GRID_COLS, rows: GRID_ROWS, luma: new Uint8Array(GRID_COLS * GRID_ROWS).fill(235) },
    };
    const after: Frame = { ...before, grid: { ...before.grid, luma: new Uint8Array(before.grid.luma) } };
    // The button and its text stay put; only the hovered background fill changes.
    for (let y = Math.floor(target.y * GRID_ROWS / 1000); y < Math.ceil((target.y + target.h) * GRID_ROWS / 1000); y++) {
      for (let x = Math.floor(target.x * GRID_COLS / 1000); x < Math.ceil((target.x + target.w) * GRID_COLS / 1000); x++) {
        after.grid.luma[y * GRID_COLS + x] = 180;
      }
    }

    let frame = before;
    let replans = 0;
    const timers: { ms: number; fn(): void; cancelled: boolean }[] = [];
    const guide = createGuide({
      displayId: 7,
      send() {},
      capture: async () => frame,
      listen: () => Object.assign(() => {}, { clicks() {} }),
      replan: async () => { replans++; },
      finish() {},
      onEnd() {},
      log() {},
      sleep: async () => {},
      after: (ms, fn) => {
        const timer = { ms, fn, cancelled: false };
        timers.push(timer);
        return () => { timer.cancelled = true; };
      },
    });

    try {
      guide.push({ say: 'Click the button', actions: [
        { op: 'box', id: 'target', ...target, color: 'red' },
        { op: 'wait', for: 'click', ...target },
      ] } as Step);
      await tick();
      frame = after;
      const poll = timers.find((timer) => timer.ms === 1000 && !timer.cancelled);
      assert.ok(poll, 'guide arms a screen poll while waiting');
      poll.cancelled = true;
      poll.fn();
      await tick();
      await tick();
      assert.equal(replans, 0, 'ordinary hover styling must not replace the guide');
    } finally {
      guide.end('superseded');
    }
  });
}
