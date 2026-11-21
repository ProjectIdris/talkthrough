import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dataBadge } from '../src/shared/data-badge.ts';
import type { VoiceKind } from '../src/shared/data-badge.ts';
import { stepPlan } from '../src/main/model-plan.ts';
import { settingsFromRaw } from '../src/main/settings.ts';
import { TRAY_TIP_MAX, trayTip } from '../src/main/tray-state.ts';
import type { TrayState } from '../src/main/tray-state.ts';
import { HudState, MORE_DELAY_MS, shownStatus } from '../src/overlay/hud.ts';

/** The badge for a settings file's contents, the way main words it: the plan the models are built from, and what hears and speaks. */
function badgeFor(raw: Record<string, unknown>, hearing: string[] = ['windows-speech'], voice: VoiceKind = 'system') {
  const s = settingsFromRaw(raw);
  const plan = stepPlan(s);
  return dataBadge({ model: plan.first.route, laterRoute: plan.later?.route, hearing, voice, detailRoute: s.detailRoute, backendUrl: s.backendUrl, openaiBaseUrl: s.openaiBaseUrl });
}

test('the screenshot and the question: "stays on this PC" for the local model, the provider for the others', () => {
  assert.equal(badgeFor({ model: 'local' }).question, 'stays on this PC');
  assert.equal(badgeFor({ model: 'claude' }).question, 'Claude');
  assert.equal(badgeFor({ model: 'codex' }).question, 'Codex');
  assert.equal(badgeFor({ model: 'openai' }).question, 'OpenAI');
});

test('a later step written by another route sends the screenshot there too, so both providers are named; the same route twice is named once', () => {
  assert.equal(badgeFor({ model: 'claude', laterRoute: 'codex' }).question, 'Claude and Codex');
  assert.equal(badgeFor({ model: 'local', laterRoute: 'openai' }).question, 'OpenAI', 'a local first step and a remote later one: the remote one gets it');
  assert.equal(badgeFor({ model: 'local', laterRoute: 'claude', laterModel: 'x' }).question, 'Claude');
  assert.equal(badgeFor({ model: 'claude', laterRoute: 'claude', laterModel: 'claude-sonnet-5-5' }).question, 'Claude', 'a later model on the same route sends it to the same provider');
  assert.equal(badgeFor({ model: 'local', laterRoute: 'local', laterModel: 'other' }).question, 'stays on this PC');
});

test('the recording: the speech server, local whisper or Windows speech, by the first engine that is tried', () => {
  assert.equal(badgeFor({}, ['local-speech-server', 'windows-speech']).recording, 'speech server');
  assert.equal(badgeFor({}, ['local-speech-server', 'whisper-cpp', 'windows-speech']).recording, 'speech server');
  assert.equal(badgeFor({}, ['whisper-cpp', 'windows-speech']).recording, 'local whisper (this PC)');
  assert.equal(badgeFor({}, ['windows-speech']).recording, 'Windows speech (this PC)');
  assert.equal(badgeFor({}, []).recording, null, 'nothing can hear: nothing is recorded to say where it goes');
});

test('the spoken answer: the voice server, the system voice, or nothing for text only', () => {
  assert.equal(badgeFor({}, ['windows-speech'], 'server').voice, 'voice server');
  assert.equal(badgeFor({}, ['windows-speech'], 'system').voice, 'system voice (this PC)');
  assert.equal(badgeFor({}, ['windows-speech'], 'none').voice, null);
});

test('one short line of the three, quiet and in one place; a part that does not apply is left out', () => {
  assert.equal(badgeFor({ model: 'local' }).line, 'Screen & question: stays on this PC · Recording: Windows speech (this PC) · Voice: system voice (this PC)');
  assert.equal(badgeFor({ model: 'claude' }, ['local-speech-server'], 'server').line, 'Screen & question: Claude · Recording: speech server · Voice: voice server');
  assert.equal(badgeFor({ model: 'codex' }, [], 'none').line, 'Screen & question: Codex');
});

test('every connector with every hearing and voice choice: the line has each part and the tray tip keeps all of it', () => {
  const states: TrayState[] = ['ready', 'listening', 'thinking', 'needs'];
  for (const model of ['local', 'claude', 'codex', 'openai'] as const) {
    for (const laterRoute of ['', 'local', 'claude', 'codex', 'openai'] as const) {
      for (const hearing of [['local-speech-server'], ['whisper-cpp'], ['windows-speech']]) {
        for (const voice of ['server', 'system'] as const) {
          const b = badgeFor({ model, laterRoute }, hearing, voice);
          assert.ok(b.line.length <= 112, b.line);
          for (const state of states) {
            const tip = trayTip(state, b.line);
            assert.ok(tip.length <= TRAY_TIP_MAX, `${tip.length}: ${tip}`);
            assert.ok(tip.includes(b.line), `the tip is not cut: ${tip}`);
          }
        }
      }
    }
  }
});

test('the tray tip is the old one without a badge, and puts the badge on a second line with one', () => {
  assert.equal(trayTip('ready'), 'Talkthrough: Talkthrough is ready');
  assert.equal(trayTip('listening', 'Screen & question: Claude'), 'Talkthrough: Listening\nScreen & question: Claude');
});

test('the overlay shows the badge only with the listening cue, and any other status takes it away', () => {
  const hud = new HudState();
  hud.setStatus('listening', 'Screen & question: Claude');
  assert.equal(hud.view(0).badge, 'Screen & question: Claude');
  hud.setStatus('working');
  assert.equal(hud.view(0).badge, undefined);
  hud.setStatus('listening');
  assert.equal(hud.view(0).badge, undefined, 'no line given: none shown');
  hud.setStatus('listening', 'x');
  hud.newTurn();
  assert.deepEqual(hud.view(0), { status: 'idle', offer: null, notice: null });
});

test('a local answer that can still go to a hosted detail route never says the question stays on this PC: the detail destination is named', () => {
  const b = badgeFor({ model: 'local', detailRoute: 'claude' });
  assert.equal(b.question, 'answer on this PC, detail: Claude');
  assert.ok(!/stays on this PC/.test(b.line), b.line);
  assert.equal(badgeFor({ model: 'claude', detailRoute: 'codex' }).question, 'Claude, detail: Codex');
  assert.equal(badgeFor({ model: 'claude', detailRoute: 'claude' }).question, 'Claude', 'a provider already named is not said twice');
  assert.equal(badgeFor({ model: 'local', detailRoute: 'local' }).question, 'stays on this PC', 'a local detail route goes nowhere');
});

test('a remote backend that is handed the question is named by host; one on this PC is not', () => {
  const b = badgeFor({ model: 'local', backendUrl: 'https://backend.example.net/ask' });
  assert.equal(b.question, 'answer on this PC, handoff: backend.example.net');
  assert.ok(!/stays on this PC/.test(b.line), b.line);
  assert.equal(badgeFor({ model: 'claude', detailRoute: 'codex', backendUrl: 'https://backend.example.net/ask' }).question, 'Claude, detail: Codex, handoff: backend.example.net');
  assert.equal(badgeFor({ model: 'local', backendUrl: 'http://127.0.0.1:8090/ask' }).question, 'stays on this PC');
  assert.equal(badgeFor({ model: 'local', backendUrl: 'http://localhost:8090' }).question, 'stays on this PC');
  assert.equal(badgeFor({ model: 'local', backendUrl: 'http://[::1]:8090' }).question, 'stays on this PC');
});

test("the OpenAI route says OpenAI only for OpenAI's own host; any other endpoint is OpenAI-compatible with its host", () => {
  assert.equal(badgeFor({ model: 'openai' }).question, 'OpenAI');
  assert.equal(badgeFor({ model: 'openai', openaiBaseUrl: 'https://api.openai.com/v1' }).question, 'OpenAI');
  assert.equal(badgeFor({ model: 'openai', openaiBaseUrl: 'https://gateway.example.org/v1' }).question, 'OpenAI-compatible (gateway.example.org)');
  assert.equal(badgeFor({ model: 'openai', openaiBaseUrl: 'https://api.openai.com.evil.example/v1' }).question, 'OpenAI-compatible (api.openai.com.evil.example)', 'a lookalike host is not OpenAI');
  assert.equal(badgeFor({ model: 'openai', openaiBaseUrl: 'https://notopenai.com/v1' }).question, 'OpenAI-compatible (notopenai.com)', 'a host that only ends like OpenAI is not OpenAI');
  assert.equal(badgeFor({ model: 'claude', detailRoute: 'openai', openaiBaseUrl: 'https://gateway.example.org/v1' }).question, 'Claude, detail: OpenAI-compatible (gateway.example.org)');
  assert.equal(badgeFor({ model: 'claude', laterRoute: 'openai', laterModel: 'x', openaiBaseUrl: 'https://gateway.example.org/v1' }).question, 'Claude and OpenAI-compatible (gateway.example.org)');
  assert.ok(!/OpenAI(?!-)/.test(badgeFor({ model: 'openai', openaiBaseUrl: 'https://gateway.example.org/v1' }).line), 'no bare OpenAI');
});

test('the longest honest line still fits the tray tip with its state line', () => {
  const b = badgeFor({ model: 'local', detailRoute: 'claude', backendUrl: 'https://backend.example.net/ask' }, ['local-speech-server'], 'server');
  const tip = trayTip('listening', b.line);
  assert.ok(tip.length <= TRAY_TIP_MAX, `${tip.length}: ${tip}`);
  assert.ok(tip.includes('handoff: backend.example.net'), tip);
});

test('the cue shows the whole badge line: it wraps and is never cut with an ellipsis', () => {
  const html = readFileSync(new URL('../src/overlay/index.html', import.meta.url), 'utf8');
  const rule = html.split(/\r?\n/).find((l) => l.includes('#status .badge {')) ?? '';
  assert.ok(rule, 'the badge rule is there');
  assert.ok(!/text-overflow/.test(rule) && !/nowrap/.test(rule), rule);
  assert.match(rule, /white-space: normal/);
});

test('the badge and the wait pill share the status pill: the listening cue keeps its line, Thinking and More coming carry none', () => {
  const hud = new HudState();
  hud.setStatus('listening', 'Screen & question: Claude');
  assert.equal(shownStatus(hud, 0), 'listening');
  assert.equal(hud.view(0).badge, 'Screen & question: Claude');
  hud.setStatus('working');
  assert.equal(shownStatus(hud, 1), 'working', 'Thinking takes the pill over once the question is sent');
  assert.equal(hud.view(1).badge, undefined, 'and the line is gone with the listening cue');
  const waiting = new HudState();
  waiting.setAwaitingNext(true, 0);
  assert.equal(shownStatus(waiting, MORE_DELAY_MS), 'more', 'More coming takes the pill between steps');
  assert.equal(waiting.view(MORE_DELAY_MS).badge, undefined, 'and carries no line');
});

test('the page puts the badge line on the status pill from the view alone: showHud sets data-badge and the text when there is one, and takes it off when there is not', () => {
  const src = readFileSync(new URL('../src/overlay/overlay.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /if \(v\.badge\) \{\s*statusEl\.setAttribute\('data-badge', ''\);\s*if \(statusBadge\.textContent !== v\.badge\) statusBadge\.textContent = v\.badge;\s*\} else statusEl\.removeAttribute\('data-badge'\);/);
});
