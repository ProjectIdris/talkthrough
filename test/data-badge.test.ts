import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dataBadge } from '../src/shared/data-badge.ts';
import type { VoiceKind } from '../src/shared/data-badge.ts';
import { stepPlan } from '../src/main/model-plan.ts';
import { settingsFromRaw } from '../src/main/settings.ts';
import { TRAY_TIP_MAX, trayTip } from '../src/main/tray-state.ts';
import type { TrayState } from '../src/main/tray-state.ts';
import { HudState } from '../src/overlay/hud.ts';

/** The badge for a settings file's contents, the way main words it: the plan the models are built from, and what hears and speaks. */
function badgeFor(raw: Record<string, unknown>, hearing: string[] = ['windows-speech'], voice: VoiceKind = 'system') {
  const s = settingsFromRaw(raw);
  const plan = stepPlan(s);
  return dataBadge({ model: plan.first.route, laterRoute: plan.later?.route, hearing, voice });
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
