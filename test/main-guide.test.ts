import assert from 'node:assert/strict';
import test from 'node:test';
import { createGuide, guideQuestion, waitOf } from '../src/main/guide.ts';
import type { Click, Frame, GuideEnd, GuideEvent, GuideListener } from '../src/main/guide.ts';
import type { Step } from '../src/scene/index.ts';
import type { SceneMessage } from '../src/shared/ipc.ts';
import { GRID_COLS, GRID_ROWS } from '../src/shared/screen-diff.ts';
import type { Grid } from '../src/shared/screen-diff.ts';

test('guide disarms click observation after one matched click and keeps Escape', async () => {
  let listener!: GuideListener;
  const switches: boolean[] = [];
  const statuses: string[] = [];
  let captures = 0;
  let resolveCapture!: (value: Frame) => void;
  const held = new Promise<Frame>((r) => { resolveCapture = r; });
  const g = createGuide({ displayId: 7, send: (m) => { if (m.kind === 'status') statuses.push(m.status); }, capture: () => { captures++; return held; },
    listen: (l) => { listener = l; return Object.assign(() => {}, { clicks: (on: boolean) => switches.push(on) }); },
    replan: async () => {}, finish: () => {}, onEnd: () => {}, log: () => {}, sleep: async () => {}, after: () => () => {} });
  g.push(guideStep('one', TARGET));
  listener.up(on);
  assert.equal(captures, 1, 'orphan release must not start a check');
  assert.equal(statuses.at(-1), 'waiting', 'orphan release must leave the step waiting');
  listener.down({ ...on, button: 1 }); listener.up({ ...on, button: 2 });
  assert.equal(statuses.at(-1), 'waiting', 'a different button cannot complete the press');
  listener.up({ ...on, button: 1 });
  assert.equal(switches.at(-1), false, 'mouse observer disarmed on accepted release');
  const n = captures; listener.down(on); listener.up(on);
  assert.equal(captures, n, 'extra callbacks while checking are discarded');
  listener.escape(); resolveCapture(SAME);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(g.active, false, 'Escape stays active and stale work cannot rearm');
});

test('a delayed replan ignores clicks until its next waiting step arrives', async () => {
  let listener!: GuideListener;
  const switches: boolean[] = [];
  let screen = SAME;
  let finishResponse!: () => void;
  const response = new Promise<void>((r) => { finishResponse = r; });
  let replans = 0;
  let g!: ReturnType<typeof createGuide>;
  g = createGuide({ displayId: 7, send: () => {}, capture: async () => screen,
    listen: (l) => { listener = l; return Object.assign(() => {}, { clicks: (on: boolean) => switches.push(on) }); },
    replan: async () => { replans++; await response; g.push(guideStep('new', TARGET)); },
    finish: () => {}, onEnd: () => {}, log: () => {}, sleep: async () => {}, after: () => () => {} });
  g.push(guideStep('one', TARGET));
  listener.down(away); await Promise.resolve(); screen = TURNED; listener.up(away);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(replans, 1);
  assert.equal(switches.at(-1), false, 'clicks stay disarmed while the next response is unavailable');
  listener.down(on); listener.up(on);
  assert.equal(replans, 1, 'extra click does not start a second request');
  finishResponse(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(switches.at(-1), true, 'the live next wait rearms after response');
  g.end('superseded');
});

test('a superseded replan failure cannot end a newer guide interaction', async () => {
  let listener!: GuideListener, screen = SAME, calls = 0;
  let rejectOld!: (error: Error) => void;
  const old = new Promise<void>((_, reject) => { rejectOld = reject; });
  const never = new Promise<void>(() => {});
  const events: SceneMessage[] = [];
  let g!: ReturnType<typeof createGuide>;
  g = createGuide({ displayId: 7, send: (m) => events.push(m), capture: async () => screen,
    listen: (l) => { listener = l; return Object.assign(() => {}, { clicks: () => {} }); },
    replan: async () => { calls++; if (calls === 1) { g.push(guideStep('next', TARGET)); await old; } else await never; },
    finish: () => {}, onEnd: () => {}, log: () => {}, sleep: async () => {}, after: () => () => {} });
  g.push(guideStep('first', TARGET));
  listener.down(away); await Promise.resolve(); screen = TURNED; listener.up(away);
  await new Promise((r) => setTimeout(r, 5));
  listener.down(away); await Promise.resolve(); screen = OTHER; listener.up(away);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls, 2);
  rejectOld(new Error('stale failure'));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(g.active, true, 'old request failure must not end the current guide');
  assert.equal(events.some((m) => m.kind === 'clear'), false);
  g.end('superseded');
});

const flat = (v: number): Grid => ({ cols: GRID_COLS, rows: GRID_ROWS, luma: new Uint8Array(GRID_COLS * GRID_ROWS).fill(v) });
const frame = (v: number): Frame => ({ screenshot: { mime: 'image/png', base64: `f${v}`, width: 10, height: 10 }, grid: flat(v) });
const localChange = (base: Frame): Frame => {
  const luma = new Uint8Array(base.grid.luma);
  for (let y = 5; y < 13; y++) for (let x = 65; x < 81; x++) luma[y * GRID_COLS + x] = 90;
  return { screenshot: { ...base.screenshot, base64: 'near-target-change' }, grid: { ...base.grid, luma } };
};
/** The same screen again; a page that turned (every block differs); another page. */
const SAME = frame(235), TURNED = frame(90), OTHER = frame(150);

const guideStep = (say: string, target?: { x: number; y: number; w: number; h: number }): Step => ({
  say,
  actions: [{ op: 'box', id: `b-${say}`, x: 10, y: 10, w: 100, h: 50, color: 'red' }, { op: 'wait', for: 'click', ...(target ?? {}) }],
});
const TARGET = { x: 400, y: 100, w: 100, h: 40 };
const on: Click = { x: 450, y: 120, displayId: 7 };
const away: Click = { x: 800, y: 800, displayId: 7 };

type Replan = (info: { frame: Frame; click?: Click | null; history: readonly GuideEvent[]; shown: readonly Step[]; clears: readonly string[] }) => Promise<void>;

/**
 * A guide with a screen that starts as `first` and becomes whatever a click is told to make it (after the
 * button goes down, as it would in an app).
 */
function rig(first: Frame, options: { replan?: Replan; readWindow?: () => Promise<{ id: number; bounds: { x: number; y: number; width: number; height: number } } | null>; capture?: () => Promise<Frame>; sleep?: (ms: number) => Promise<void> } = {}) {
  const sent: SceneMessage[] = [];
  let listener: GuideListener | undefined;
  let listening = 0;
  let stopped = 0;
  let finished = 0;
  const ends: GuideEnd[] = [];
  const timers: Array<{ ms: number; run: () => void; canceled: boolean }> = [];
  let screen = first;
  const g = createGuide({
    displayId: 7,
    send: (m) => void sent.push(m),
    capture: options.capture ?? (async () => screen),
    readWindow: options.readWindow,
    listen: (l) => {
      listener = l;
      listening++;
      return () => void stopped++;
    },
    replan: options.replan ?? (async () => undefined),
    finish: () => {
      finished++;
      sent.push({ kind: 'end' });
    },
    onEnd: (why) => void ends.push(why),
    log: () => undefined,
    sleep: options.sleep ?? (async () => undefined),
    after: (ms, run) => {
      const timer = { ms, run, canceled: false };
      timers.push(timer);
      return () => { timer.canceled = true; };
    },
  });
  const kinds = () => sent.map((m) => (m.kind === 'status' ? `status:${m.status}` : m.kind === 'notice' ? `notice:${m.level}` : m.kind));
  const click = async (c: Click, makes?: Frame) => {
    listener!.down(c);
    await new Promise((r) => setTimeout(r, 1));
    if (makes) screen = makes;
    listener!.up(c);
    await new Promise((r) => setTimeout(r, 5));
  };
  const says = () => sent.filter((m): m is Extract<SceneMessage, { kind: 'step' }> => m.kind === 'step').map((m) => m.step.say);
  return {
    g, sent, kinds, click, says, ends, timers,
    fireWatch: async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const timer = timers.find((candidate) => candidate.ms === 1000 && !candidate.canceled);
      assert.ok(timer, 'a visible-state poll is armed while the guide waits');
      timer.canceled = true;
      timer.run();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    get listener() { return listener!; },
    get listening() { return listening; },
    get stopped() { return stopped; },
    get finished() { return finished; },
  };
}

test('a step with a wait names its target; one without names nothing', () => {
  assert.deepEqual(waitOf(guideStep('a', TARGET)), { target: TARGET });
  assert.deepEqual(waitOf(guideStep('a')), { target: null });
  assert.equal(waitOf({ say: 'x', actions: [] }), null);
});

test('the first step is shown and the app waits; the next comes only after a click on the target that changes the screen', async () => {
  const r = rig(SAME);
  r.g.push(guideStep('one', TARGET));
  r.g.push(guideStep('two', TARGET));
  assert.deepEqual(r.kinds(), ['step', 'status:waiting'], 'only the first step shows');
  assert.equal(r.listening, 1);
  await r.click(on, TURNED);
  const steps = r.sent.filter((m): m is Extract<SceneMessage, { kind: 'step' }> => m.kind === 'step');
  assert.equal(steps.length, 2);
  assert.deepEqual(steps[1]!.step.actions[0], { op: 'clear', target: 'b-one' }, 'the second step takes the first step marks away');
  assert.equal(steps[0]!.step.actions[0]!.op, 'box', 'the first one does not clear what the answer already drew');
  assert.equal(r.kinds().at(-1), 'status:waiting');
});

test('a click on the target that changes nothing keeps waiting, says so once, and a later try can succeed', async () => {
  const r = rig(SAME);
  r.g.push(guideStep('one', TARGET));
  r.g.push(guideStep('two', TARGET));
  await r.click(on);
  assert.equal(r.says().length, 1);
  assert.equal(r.kinds().filter((k) => k === 'notice:info').length, 1);
  await r.click(on);
  assert.equal(r.kinds().filter((k) => k === 'notice:info').length, 1, 'told only once');
  assert.equal(r.says().length, 1);
  await r.click(on, TURNED);
  assert.equal(r.says().length, 2);
});

test('the guide ends when the last step is done and the model has finished', async () => {
  const r = rig(SAME);
  r.g.push(guideStep('only', TARGET));
  r.g.streamEnded();
  assert.equal(r.finished, 0);
  await r.click(on, TURNED);
  assert.equal(r.finished, 1);
  assert.deepEqual(r.ends, ['finished']);
  assert.equal(r.stopped, 1);
  assert.equal(r.g.active, false);
  r.g.push(guideStep('late'));
  assert.equal(r.says().length, 1, 'nothing more after the end');
});

test('a plain step after a waiting one is shown at once after the click; the guide waits again at the next waiting step', async () => {
  const r = rig(SAME);
  r.g.push(guideStep('one', TARGET));
  r.g.push({ say: 'Nice.', actions: [{ op: 'label', id: 'l', x: 1, y: 1, text: 'ok', color: 'green' }] });
  r.g.push(guideStep('three', TARGET));
  await r.click(on, TURNED);
  assert.deepEqual(r.says(), ['one', 'Nice.', 'three']);
  assert.equal(r.kinds().at(-1), 'status:waiting');
});

test('a click away from the target that changes the screen asks for a new plan from the new screen, with the history', async () => {
  const got: Array<{ frame: Frame; click: Click; history: GuideEvent[]; shown: Step[] }> = [];
  const holder: { g?: ReturnType<typeof rig>['g'] } = {};
  const r = rig(SAME, {
    replan: async (info) => {
      got.push({ frame: info.frame, click: info.click!, history: [...info.history], shown: [...info.shown] });
      holder.g!.push(guideStep('new one', TARGET));
      holder.g!.streamEnded();
    },
  });
  holder.g = r.g;
  r.g.push(guideStep('one', TARGET));
  r.g.push(guideStep('two', TARGET));
  await r.click(away, OTHER);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.frame, OTHER);
  assert.deepEqual(got[0]!.click, away);
  assert.deepEqual(got[0]!.history.map((h) => [h.say, h.outcome]), [['one', 'elsewhere']]);
  assert.equal(got[0]!.shown.length, 1);
  assert.deepEqual(r.says(), ['one', 'new one'], 'the old plan is dropped and the new first step shows');
  assert.equal(r.kinds().at(-1), 'status:waiting');
});

test('a click elsewhere that changes nothing is ignored: the plan still stands', async () => {
  let replans = 0;
  const r = rig(SAME, { replan: async () => void replans++ });
  r.g.push(guideStep('one', TARGET));
  r.g.push(guideStep('two', TARGET));
  await r.click(away);
  assert.equal(replans, 0);
  assert.equal(r.kinds().at(-1), 'status:waiting');
  assert.equal(r.sent.filter((m) => m.kind === 'notice').length, 0, 'no fuss about a stray click');
});

test('a click on another display counts as elsewhere', async () => {
  let replans = 0;
  const r = rig(SAME, { replan: async () => void replans++ });
  r.g.push(guideStep('one', TARGET));
  await r.click({ ...on, displayId: 9 }, OTHER);
  assert.equal(replans, 1);
});

test('Escape ends the guide, clears the page and stops listening', async () => {
  const r = rig(SAME);
  r.g.push(guideStep('one', TARGET));
  r.listener.escape();
  assert.deepEqual(r.ends, ['escape']);
  assert.deepEqual(r.kinds().slice(-2), ['status:idle', 'clear']);
  assert.equal(r.stopped, 1);
  assert.equal(r.finished, 0);
  await r.click(on);
  assert.equal(r.kinds().at(-1), 'clear', 'a click after the end does nothing');
});

test('the chord (a new question) ends the guide without touching the page', () => {
  const r = rig(SAME);
  r.g.push(guideStep('one', TARGET));
  const before = r.sent.length;
  r.g.end('superseded');
  assert.equal(r.sent.length, before);
  assert.deepEqual(r.ends, ['superseded']);
  assert.equal(r.stopped, 1);
});

test('a guide nobody clicks on gives up after its time and clears the page', () => {
  const r = rig(SAME);
  r.g.push(guideStep('one', TARGET));
  const idle = r.timers.filter((timer) => timer.ms === 10 * 60_000 && !timer.canceled);
  assert.ok(idle.length >= 1);
  idle.at(-1)!.run();
  assert.deepEqual(r.ends, ['idle']);
  assert.equal(r.kinds().at(-1), 'clear');
});

test('scrolling while a guide waits clears its arrow and replans from the changed screen', async () => {
  const replans: Array<{ frame: Frame; click?: Click | null; history: readonly GuideEvent[]; clears: readonly string[] }> = [];
  const r = rig(SAME, { replan: async (info) => { replans.push(info); } });
  r.g.push(checklistStep('one'));
  r.listener.wheel?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(replans.length, 1);
  assert.equal(replans[0]!.click, null, 'a scroll has no click location');
  assert.equal(replans[0]!.history.at(-1)!.outcome, 'changed');
  assert.match(guideQuestion('original request', replans[0]!), /screen or foreground window changed while they were choosing/);
  assert.ok(replans[0]!.clears.includes('b-one') && replans[0]!.clears.includes('plan'));
  const clearIndex = r.sent.findIndex((message) => message.kind === 'clear');
  const noticeIndex = r.sent.findIndex((message) => message.kind === 'step' && message.step.say.includes('screen changed'));
  assert.ok(clearIndex >= 0 && noticeIndex > clearIndex, 'the page clears immediately, then gives the short notice before the replacement arrives');
});

test('typing while a guide waits invalidates the step before any further click', async () => {
  let replans = 0;
  const r = rig(SAME, { replan: async () => { replans++; } });
  r.g.push(guideStep('one', TARGET));
  r.listener.key?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(replans, 1);
  assert.equal(r.kinds().at(-1), 'status:working');
});

test('moving or resizing the foreground target window while waiting triggers replanning', async () => {
  for (const change of [{ x: 80, width: 800 }, { x: 10, width: 900 }]) {
    let bounds = { x: 10, y: 20, width: 800, height: 600 };
    let replans = 0;
    const r = rig(SAME, { readWindow: async () => ({ id: 11, bounds }), replan: async () => { replans++; } });
    r.g.push(guideStep('one', TARGET));
    await new Promise((resolve) => setTimeout(resolve, 0));
    bounds = { ...bounds, ...change };
    await r.fireWatch();
    assert.equal(replans, 1);
    assert.equal(r.g.active, true, 'the guide remains alive while a new plan is requested');
    r.g.end('superseded');
  }
});

test('a known window move clears immediately while the poll capture is still pending', async () => {
  let bounds = { x: 10, y: 20, width: 800, height: 600 };
  let captures = 0;
  let releaseCapture!: (frame: Frame) => void;
  const r = rig(SAME, {
    readWindow: async () => ({ id: 11, bounds }),
    capture: () => ++captures === 1 ? Promise.resolve(SAME) : new Promise<Frame>((resolve) => { releaseCapture = resolve; }),
  });
  try {
    r.g.push(guideStep('one', TARGET));
    await new Promise((resolve) => setTimeout(resolve, 0));
    bounds = { ...bounds, x: 80 };
    const timer = r.timers.find((candidate) => candidate.ms === 1000 && !candidate.canceled);
    assert.ok(timer);
    timer.canceled = true;
    timer.run();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    assert.equal(captures, 2, 'only the settled replacement capture starts; the change-detection capture is skipped');
    assert.ok(r.sent.some((message) => message.kind === 'clear'), 'the known move clears without waiting for a screenshot');
  } finally {
    releaseCapture?.(SAME);
    r.g.end('superseded');
  }
});

test('a new foreground modal while waiting invalidates the old target', async () => {
  let foreground = { id: 11, bounds: { x: 10, y: 20, width: 800, height: 600 } };
  let replans = 0;
  const r = rig(SAME, { readWindow: async () => foreground, replan: async () => { replans++; } });
  r.g.push(guideStep('one', TARGET));
  await Promise.resolve();
  foreground = { id: 22, bounds: { x: 40, y: 50, width: 500, height: 400 } };
  await r.fireWatch();
  assert.equal(replans, 1);
});

test('a screen change near the target while waiting invalidates the old target', async () => {
  let screen = SAME;
  let replans = 0;
  const r = rig(SAME, { capture: async () => screen, replan: async () => { replans++; } });
  r.g.push(guideStep('one', TARGET));
  await Promise.resolve();
  screen = localChange(SAME);
  await r.fireWatch();
  assert.equal(replans, 1);
});

test('a button-sized hover brightness change does not replan the guide', async () => {
  let screen = SAME;
  let replans = 0;
  const r = rig(SAME, { capture: async () => screen, replan: async () => { replans++; } });
  r.g.push(guideStep('one', TARGET));
  await Promise.resolve();
  const luma = new Uint8Array(SAME.grid.luma);
  for (let y = 9; y < 13; y++) for (let x = 64; x < 80; x++) luma[y * GRID_COLS + x] = 180;
  screen = { ...SAME, grid: { ...SAME.grid, luma } };
  await r.fireWatch();
  assert.equal(replans, 0);
  assert.equal(r.g.active, true);
  r.g.end('superseded');
});

test('a late screen poll cannot replan after Escape', async () => {
  let resolveFresh!: (frame: Frame) => void;
  let calls = 0;
  let replans = 0;
  const r = rig(SAME, {
    capture: () => {
      calls++;
      if (calls === 1) return Promise.resolve(SAME);
      if (calls === 2) return Promise.resolve(TURNED);
      return new Promise<Frame>((resolve) => { resolveFresh = resolve; });
    },
    replan: async () => { replans++; },
  });
  r.g.push(guideStep('one', TARGET));
  await Promise.resolve();
  const poll = r.fireWatch();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 3, 'change detection is followed by a fresh settled capture');
  r.listener.escape();
  resolveFresh(OTHER);
  await poll;
  assert.equal(replans, 0);
  assert.deepEqual(r.ends, ['escape']);
});

test('invalidating a wait notifies its streamed producer synchronously', async () => {
  let listener!: GuideListener;
  let cancelled = 0;
  const guide = createGuide({ displayId: 7, send: () => {}, capture: async () => SAME,
    listen: (value) => { listener = value; return () => undefined; }, replan: async () => undefined, finish: () => {}, onEnd: () => {}, log: () => {},
    invalidateProducer: () => { cancelled++; }, sleep: async () => undefined, after: () => () => undefined });
  guide.push(guideStep('one', TARGET));
  listener.key?.();
  assert.equal(cancelled, 1);
  guide.end('superseded');
});

test('an old producer step arriving during settle cannot precede the fresh plan', async () => {
  let releaseSettle!: () => void;
  const settling = new Promise<void>((resolve) => { releaseSettle = resolve; });
  let r!: ReturnType<typeof rig>;
  r = rig(SAME, { sleep: async () => settling, replan: async () => { r.g.push(guideStep('fresh plan', TARGET)); } });
  try {
    r.g.push(guideStep('original', TARGET));
    r.listener.wheel?.();
    r.g.push(guideStep('late old producer', TARGET));
    releaseSettle();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(!r.says().includes('late old producer'));
    assert.ok(r.says().includes('fresh plan'));
  } finally {
    releaseSettle();
    r.g.end('superseded');
  }
});

test('a replan result that arrives after Escape cannot redraw the stale arrow', async () => {
  let finishReplan!: () => void;
  let r!: ReturnType<typeof rig>;
  r = rig(SAME, { replan: async () => {
    await new Promise<void>((resolve) => { finishReplan = resolve; });
    r.g.push(guideStep('stale result', TARGET));
  } });
  r.g.push(guideStep('current', TARGET));
  r.listener.wheel?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const shownBeforeEscape = r.says();
  r.listener.escape();
  finishReplan();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(r.says(), shownBeforeEscape);
  assert.equal(r.g.active, false);
});

test('a plan that cannot be made ends the guide with an error notice', async () => {
  const r = rig(SAME, { replan: async () => { throw new Error('model down'); } });
  r.g.push(guideStep('one', TARGET));
  await r.click(away, OTHER);
  assert.deepEqual(r.ends, ['failed']);
  assert.ok(r.sent.some((m) => m.kind === 'notice' && m.level === 'error'));
  assert.equal(r.kinds().at(-1), 'clear');
});

test('the history handed to a new plan keeps the last eight events only', async () => {
  let seen: GuideEvent[] = [];
  const holder: { g?: ReturnType<typeof rig>['g'] } = {};
  // twelve steps followed (the screen alternates), then a click elsewhere
  const r = rig(SAME, { replan: async (info) => { seen = [...info.history]; holder.g!.streamEnded(); } });
  holder.g = r.g;
  for (let i = 0; i < 14; i++) r.g.push(guideStep(`s${i}`, TARGET));
  for (let i = 0; i < 12; i++) await r.click(on, frame(i % 2 === 0 ? 90 : 235));
  await r.click(away, OTHER);
  assert.ok(r.says().length > 8, 'the walk went on');
  assert.ok(seen.length > 0 && seen.length <= 8, `history was ${seen.length}`);
});

test('the screen could not be looked at: the guide keeps waiting instead of moving on', async () => {
  const sent: SceneMessage[] = [];
  let listener: GuideListener | undefined;
  const g = createGuide({
    displayId: 7,
    send: (m) => void sent.push(m),
    capture: async () => { throw new Error('no capture'); },
    listen: (l) => ((listener = l), () => undefined),
    replan: async () => undefined,
    finish: () => undefined,
    onEnd: () => undefined,
    log: () => undefined,
    sleep: async () => undefined,
    after: () => () => undefined,
  });
  g.push(guideStep('one', TARGET));
  g.push(guideStep('two', TARGET));
  listener!.down(on);
  listener!.up(on);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent.filter((m) => m.kind === 'step').length, 1);
});

// The checklist: a steps diagram the model draws in the first step; it stays when marks are cleared and is ticked as steps are followed.
const checklistStep = (say: string, target = TARGET): Step => ({
  say,
  actions: [
    { op: 'box', id: `b-${say}`, x: 10, y: 10, w: 100, h: 50, color: 'red' },
    { op: 'wait', for: 'click', ...target },
    { op: 'diagram', id: 'plan', kind: 'steps', x: 700, y: 100, w: 280, h: 300, title: 'Export' },
    { op: 'node', id: 'n1', of: 'plan', text: 'File menu' },
    { op: 'node', id: 'n2', of: 'plan', text: 'Export' },
    { op: 'node', id: 'n3', of: 'plan', text: 'PDF' },
  ],
});
const stepsSent = (r: ReturnType<typeof rig>) => r.sent.filter((m): m is Extract<SceneMessage, { kind: 'step' }> => m.kind === 'step').map((m) => m.step);

test('the checklist stays while each step takes away the last step marks, and a followed step is ticked on the next one', async () => {
  const r = rig(SAME);
  r.g.push(checklistStep('one'));
  r.g.push(guideStep('two', TARGET));
  r.g.push({ say: 'three', actions: [{ op: 'card', id: 'done', x: 300, y: 300, w: 300, title: 'Done', rows: ['ok'] }] });
  r.g.streamEnded();
  await r.click(on, TURNED);
  const two = stepsSent(r)[1]!.actions;
  assert.deepEqual(two.slice(0, 2), [{ op: 'clear', target: 'b-one' }, { op: 'tick', id: 'n1' }], 'its own box goes, the plan does not, and the first node is ticked');
  assert.ok(!two.some((a) => a.op === 'clear' && (a.target === 'marks' || a.target === 'plan')));
  assert.deepEqual(two.at(-1), { op: 'highlight', id: 'n2', at: 0.5 }, 'the next node is pointed at');
  await r.click(on, OTHER);
  const three = stepsSent(r)[2]!.actions;
  assert.deepEqual(three.slice(0, 2), [{ op: 'clear', target: 'b-two' }, { op: 'tick', id: 'n2' }]);
  assert.equal(r.finished, 1, 'a step with no wait ends the walk');
});

test('the last step followed is ticked on a step of its own, and a click that changed nothing ticks nothing', async () => {
  const r = rig(SAME);
  r.g.push(checklistStep('one'));
  r.g.streamEnded();
  await r.click(on);
  assert.ok(!stepsSent(r).some((s) => s.actions.some((a) => a.op === 'tick')), 'nothing changed: not ticked');
  await r.click(on, TURNED);
  const last = stepsSent(r).at(-1)!;
  assert.deepEqual(last, { say: '', actions: [{ op: 'tick', id: 'n1' }] });
  assert.equal(r.finished, 1);
});

test('a click elsewhere that changes the screen takes the old checklist away and ticks nothing; the new plan draws its own', async () => {
  let r!: ReturnType<typeof rig>;
  r = rig(SAME, { replan: async () => { r.g.push(checklistStep('again')); r.g.streamEnded(); } });
  r.g.push(checklistStep('one'));
  await r.click(away, TURNED);
  const again = stepsSent(r)[1]!.actions;
  assert.deepEqual(again.slice(0, 2), [{ op: 'clear', target: 'b-one' }, { op: 'clear', target: 'plan' }], 'the old marks and the old plan go first');
  assert.ok(!again.some((a) => a.op === 'tick'), 'a click elsewhere followed no step');
  assert.ok(again.some((a) => a.op === 'diagram'), 'and the new plan comes after');
});
