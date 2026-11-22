import { app, clipboard, dialog, powerMonitor, safeStorage, screen, shell } from 'electron';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { isCheckRun, parseArgs, realScreenRefusal, wantsSoftware } from './args.ts';
import { createHttpBackend } from '../adapters/backend.ts';
import { createClaudeModel } from '../adapters/claude-model.ts';
import { createCodexModel } from '../adapters/codex-model.ts';
import { createSpeechService } from './speech-service.ts';
import { createOpenAIModel } from '../adapters/openai-model.ts';
import { createLocalModel } from '../adapters/local-model.ts';
import { stepPlan } from './model-plan.ts';
import { dataBadge } from '../shared/data-badge.ts';
import type { Route } from '../shared/settings-form.ts';
import { createStepByStepModel } from '../adapters/step-by-step.ts';
import { createTwoStepModel } from '../adapters/two-step.ts';
import { sceneSchemaChain } from '../scene/schema.ts';
import type { Model } from '../adapters/model.ts';
import type { SpeechToText } from '../adapters/speech-to-text.ts';
import type { Screenshot } from '../adapters/types.ts';
import { displayUnderPointer } from './capture.ts';
import { runGrab } from './grab.ts';
import { gridOf } from './frame-grid.ts';
import type { Click } from './guide.ts';
import { startHotkey, watchGuideInput } from './hotkey.ts';
import { parseHotkey, pressChord } from './chord.ts';
import { createHookCare, createStallMeter, kindOfEvent } from './hook-health.ts';
import { createFrontWindowReader } from './front-window.ts';
import { createSkipCheck } from './skip-list.ts';
import { createSettingsService } from './settings-service.ts';
import { createKeyStore } from './keystore.ts';
import { createCaptureShield } from './capture-shield.ts';
import { createMedia } from './media.ts';
import { createOverlayManager } from './overlay-windows.ts';
import { createPins } from './pins.ts';
import { createPrefs } from './prefs.ts';
import { createSamplePlayer } from './samples.ts';
import { createVisualTourWindow } from './visual-tour-window.ts';
import { createSession } from './session.ts';
import { createSettingsWindow } from './settings-window.ts';
import { createGuideNavigation } from './guide-nav.ts';
import { createConsentCard } from './consent-card.ts';
import { electronCardWindow } from './consent-window.ts';
import { createNavConsent } from './nav-consent.ts';
import { createVoiceBridge, createVoiceWaker } from './voice-bridge.ts';
import { createSystemVoice } from './system-voice.ts';
import { createStageModel } from '../adapters/stage-model.ts';
import { createRecorder, recordedVoice, replayModel, runDrive, saveVoice, tapeModel } from './showcase.ts';
import { createLoopback } from './loopback.ts';
import type { DriveStep } from './showcase.ts';
import { createNavigator } from './nav.ts';
import { createHelper } from './ps-helper.ts';
import { createUiaReader, toDisplayBoxes } from './uia.ts';
import { DEFAULT_LOCAL_BASE_URL, DETAIL_EFFORT, DETAIL_MODELS, DETAIL_TIMEOUT_MS, loadSettings } from './settings.ts';
import { createTray } from './tray.ts';
import { createUpdater, trayLine, viewOf } from './updater.ts';
import { createQuestionRecord, recordDir } from './record.ts';
import { observeModel } from './record-model.ts';
import { createTrayStatus } from './tray-state.ts';
import type { TrayState } from './tray-state.ts';
import { findTools } from './tools-found.ts';
import { micLevels } from './mic-levels.ts';
import { modelLine } from './model-plan.ts';
import type { MicTestResult } from '../shared/ipc.ts';
const SYSTEM_VOICE_FIRST_AUDIO_MS = 4000;

// Nothing in this process may ever pop an error dialog on the user's screen: log it and leave.
dialog.showErrorBox = () => undefined;
process.on('uncaughtException', (error) => {
  console.error('[talkthrough] uncaught error:', error);
  app.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[talkthrough] unhandled rejection:', reason);
});

const options = parseArgs(process.argv.slice(1));

// The graphics card draws the overlay by default; with none, Chromium falls back to its software rasteriser by itself.
// `--software` (or TALKTHROUGH_SOFTWARE=1) forces the software path. `--gpu` / TALKTHROUGH_GPU=1 are the old explicit switch and now change nothing.
if (wantsSoftware(options)) app.disableHardwareAcceleration();
if (options.grab && options.grab.scaleFactor !== 1) app.commandLine.appendSwitch('force-device-scale-factor', String(options.grab.scaleFactor));
if (options.fakeMic) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  if (options.fakeMicFile) app.commandLine.appendSwitch('use-file-for-fake-audio-capture', options.fakeMicFile);
}

const startedAt = performance.now();
/** Where every log line is also sent while the record of questions is on (set once the settings are read). */
let lineSink: ((line: string) => void) | undefined;
const log = (message: string) => {
  console.log(`[talkthrough +${((performance.now() - startedAt) / 1000).toFixed(2)}s] ${message}`);
  lineSink?.(message);
};

const preload = join(__dirname, 'preload.cjs');
const audioPreload = join(__dirname, 'audio-preload.cjs');
// A stand-in overlay page may be named for development only; a packaged app always loads its own.
const overlayPage = (!app.isPackaged && process.env.TALKTHROUGH_OVERLAY_PAGE) || join(__dirname, '..', 'overlay', 'index.html');
const audioPage = join(__dirname, '..', 'audio', 'index.html');
const settingsPreload = join(__dirname, 'settings-preload.cjs');
const settingsPage = join(__dirname, '..', 'settings', 'index.html');
const firstRunPage = join(__dirname, '..', 'firstrun', 'index.html');

// A second launch must not get as far as making windows or the key hook.
const firstInstance = options.grab !== undefined || app.requestSingleInstanceLock();
if (!firstInstance) app.exit(0);

app.on('window-all-closed', () => {
  // Stay alive in the tray when every window is closed.
});

/** Checks: after a chord release, writes a picture of the overlay every so often. */
function createFrameRecorder(dir: string, everyMs: number, overlays: ReturnType<typeof createOverlayManager>, say: (line: string) => void) {
  mkdirSync(dir, { recursive: true });
  let timer: NodeJS.Timeout | null = null;
  let from = 0;
  let count = 0;
  const take = async () => {
    for (const id of overlays.displayIds()) {
      const png = await overlays.snapshot(id);
      if (png && count < 200) {
        writeFileSync(join(dir, `frame-${String(Date.now() - from).padStart(6, '0')}.png`), png);
        count++;
      }
    }
  };
  return {
    start() {
      if (timer) return;
      from = Date.now();
      timer = setInterval(() => void take().catch((e: unknown) => say(`frame: ${String(e)}`)), everyMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

async function main(): Promise<void> {
  if (!firstInstance) return;
  app.setName('Talkthrough');
  await app.whenReady();
  if (!existsSync(overlayPage)) throw new Error(`overlay page not found: ${overlayPage} (run npm run build)`);

  if (options.grab) {
    try {
      const files = await runGrab(options.grab, options.backdrop, { preload, page: overlayPage });
      for (const file of files) log(`wrote ${file}`);
      app.exit(0);
    } catch (error) {
      console.error(`[talkthrough] grab failed: ${error instanceof Error ? error.message : String(error)}`);
      app.exit(1);
    }
    return;
  }

  const settingsPath = options.settings ?? join(app.getPath('userData'), 'settings.json');
  const settings = loadSettings(settingsPath, (m) => log(`settings: ${m}`));
  log(`settings file: ${settingsPath}`);
  // The record of each question, when the person has switched it on: a folder for every question, beside whatever the log says. It is a setting, not a check run.
  const record = settings.keepRecord ? createQuestionRecord({ dir: recordDir(settings.recordFolder, app.getPath('userData')), warn: (m) => console.error(`[talkthrough] ${m}`) }) : undefined;
  if (record) {
    lineSink = (line) => {
      record.line(line);
      if (/^voice/.test(line)) record.voice(line);
    };
    log(`record of questions: on, in ${recordDir(settings.recordFolder, app.getPath('userData'))}`);
  }
  // Our windows are in every recording and screen share, and out of our own screenshot only for the moment it is taken.
  const shield = createCaptureShield({ enabled: !options.visibleToCapture, ...(options.captureSettleMs !== undefined ? { settleMs: options.captureSettleMs } : {}), log });
  const samples = createSamplePlayer(join(app.getAppPath(), 'samples', 'scenes'));
  let session: ReturnType<typeof createSession> | null = null;
  // The person's say-so before the app acts for them (a yes first, a pause any time); only where it has hands at all.
  const navConsent = settings.guideNavigation && !options.captureImage ? createNavConsent() : undefined;
  // Where "may I do that for you?" is asked: a window of its own, because the overlay cannot take a click that arrives without a mouse move.
  const consentCard = navConsent
    ? createConsentCard({
      makeWindow: () => electronCardWindow({ shield }),
      areaOf: (displayId) => screen.getAllDisplays().find((d) => d.id === displayId)?.workArea ?? null,
      onAnswer: (yes) => void navConsent.answer(yes),
    })
    : undefined;
  // A voice server, when the person has set one up (never in a development run that speaks nothing): the pages ask main for its audio.
  // With text only nothing is spoken, so no voice server is asked and no system voice is used.
  const speaking = !options.silentVoice && settings.captions !== 'text';
  const serverBridge = (settings.voiceServerUrl || options.voiceDir) && speaking
    ? ((bridge) => (options.saveVoice ? saveVoice(bridge, options.saveVoice, log) : bridge))(options.voiceDir ? recordedVoice(options.voiceDir, log) : createVoiceBridge({ url: settings.voiceServerUrl!, ...(settings.voiceServerVoice ? { voice: settings.voiceServerVoice } : {}), timeoutMs: settings.voiceTimeoutMs, log }))
    : undefined;
  // The page's own speech synthesis can only play on the default output. With a speaker chosen (Windows), the system voice is made here instead and plays through it.
  const systemVoice = settings.speaker && speaking && process.platform === 'win32' && !options.voiceDir ? createSystemVoice({ log }) : undefined;
  void systemVoice?.warm();
  const voice = serverBridge || systemVoice
    ? {
      ...(serverBridge ? { bridge: serverBridge } : {}),
      ...(systemVoice ? { system: systemVoice } : {}),
      firstAudioMs: serverBridge ? settings.voiceFirstAudioMs : SYSTEM_VOICE_FIRST_AUDIO_MS,
      cooldownMs: settings.voiceCooldownMs,
    }
    : undefined;
  // The voice server is woken with the recogniser when they share a warm-up route, and by its own otherwise.
  const voiceWaker = voice && settings.voiceServerUrl && !options.voiceDir ? createVoiceWaker({ speakUrl: settings.voiceServerUrl, ...(settings.speechServerUrl ? { except: `${settings.speechServerUrl.replace(/\/+$/, '')}/warm` } : {}), log }) : undefined;
  let overlays!: ReturnType<typeof createOverlayManager>;
  overlays = createOverlayManager({
    preload,
    page: overlayPage,
    ...(options.backdrop ? { backdrop: options.backdrop } : {}),
    shield,
    hidden: options.hidden,
    globalKeys: !isCheckRun(options),
    silent: options.silentVoice,
    captions: settings.captions,
    ...(options.windowSize ? { size: options.windowSize } : {}),
    ...(options.record && !options.recordAudio ? { muted: true } : {}),
    ...(voice ? { voice } : {}),
    ...(settings.speaker && speaking && process.platform === 'win32' ? { speaker: settings.speaker } : {}),
    onReady: log,
    ...(record
      ? {
        onPageLine: (line: string, level: 'info' | 'warning' | 'error') => {
          record.line(`page ${level}: ${line}`);
          if (/^voice/.test(line)) record.voice(line);
          if (level === 'error') record.error(`overlay page: ${line}`);
        },
      }
      : {}),
    onDone: () => {
      session?.done();
      pageDone = true;
      askDetail();
    },
    onStroke: (displayId, stroke) => session?.stroke(displayId, stroke),
    onPenFlushed: (displayId, attemptId) => session?.penFlushed(displayId, attemptId),
    onCancel: (displayId, released) => session?.cancelQuestion(displayId, released),
    onEscape: () => pressEscape(),
    answerBusy: () => session?.busy() === true,
    onOffer: (displayId) => void session?.offer(displayId),
    onFollowup: (displayId: number, command: 'start' | 'send' | 'cancel' | 'dismiss') => {
      if (command === 'start') session?.startFollowup();
      else if (command === 'send') session?.sendFollowup();
      else if (command === 'cancel') session?.cancelFollowup();
      else {
        log('answer dismissed: a click on the background');
        session?.dismiss();
        overlays.dismissAll();
      }
    },
    onPenRefused: (displayId: number, why: string) => log(`pen: a stroke from display ${displayId} was refused: ${why}`),
    onMouseState: log,
    onDismiss: () => {
      session?.dismiss();
      overlays.dismissAll();
    },
    onShowing: (displayId: number, on: boolean) => session?.setVisible(displayId, on),
    // A button on a notice or on a words-only answer: the settings (at the hearing section for a fault of hearing), the words on the clipboard, a pin.
    onAction: (displayId, action) => {
      if (action.what === 'settings') settingsWindow.open();
      else if (action.what === 'hearing') settingsWindow.open('hearing');
      else if (action.what === 'copy') clipboard.writeText(action.text);
      else session?.pin(displayId);
    },
    ...(settings.detailRoute ? { onDetail: (displayId: number) => void session?.detail(displayId) } : {}),
    onMilestone: (m) => session?.milestone(m),
  } as Parameters<typeof createOverlayManager>[0] & {
    onFollowup?: (displayId: number, command: 'start' | 'send' | 'cancel' | 'dismiss') => void;
    onDismiss?: (displayId: number) => void;
    onShowing?: (displayId: number, on: boolean) => void;
  });
  /** Escape: the question being asked is cancelled, or the answer stopped and its drawing faded away. */
  function pressEscape(): void {
    const what = session?.escape() ?? 'nothing';
    if (what !== 'cancelled') {
      log(`answer dismissed: Escape (${what})`);
      overlays.dismissAll();
    }
    overlays.refreshEscape();
  }
  overlays.start();
  const media = createMedia({ preload: audioPreload, page: audioPage });
  void media.warm();

  // How a question is heard: a speech server of the person's own, whisper.cpp once they have agreed to download it, else the recogniser Windows has.
  const speechService = createSpeechService({ dir: join(app.getPath('userData'), 'speech'), ...(settings.speechServerUrl ? { speechServerUrl: settings.speechServerUrl } : {}), ...(settings.speechLimitMs ? { speechLimitMs: settings.speechLimitMs } : {}) });
  const fixedQuestion = options.question;
  // "one || two": a different text for each question, the last one repeating
  const fixedTexts = (fixedQuestion ?? '').split('||').map((t) => t.trim());
  let spoken = 0;
  const speech: SpeechToText | null = fixedQuestion
    ? { id: 'fixed-text', transcribe: async () => ({ text: fixedTexts[Math.min(spoken++, fixedTexts.length - 1)] as string }) } // checks only: skips the speech server
    : speechService.engine;
  if (fixedQuestion) log('question text fixed for this run (no recogniser used)');
  else void speechService.status().then((s) => log(s.order.length > 0 ? `hearing: ${s.order.join(', then ')}` : 'no way to hear a question is set up'), () => undefined);
  // What hears the recording follows what is installed (a download or a removal takes effect at once), so the badge below asks the service again after either.
  let hearing: readonly string[] = [];
  let trayRefresh: (() => void) | undefined;
  const refreshHearing = (): Promise<void> => (fixedQuestion ? Promise.resolve() : speechService.status().then((s) => { hearing = s.order; trayRefresh?.(); }, () => undefined));
  void refreshHearing();
  const heardServiceForSettings: typeof speechService = {
    ...speechService,
    install: async (model, onProgress) => {
      await speechService.install(model, onProgress);
      await refreshHearing();
    },
    remove: async () => {
      await speechService.remove();
      await refreshHearing();
    },
  };

  // The API key, if the person uses that route: encrypted for their account, read only here, never logged.
  const keys = createKeyStore({ file: join(app.getPath('userData'), 'api-key.bin'), safeStorage });
  // The windows the person asked us not to look at (see skip-list.ts). The list is read each time, so one just saved protects at once.
  let skipList: readonly string[] = settings.captureBlocklist;
  // In a packaged app both the worker and the native file it loads are outside the archive (asarUnpack).
  const unpacked = (path: string): string => path.replace('app.asar' + sep, 'app.asar.unpacked' + sep);
  const frontReader = createFrontWindowReader({ file: unpacked(join(__dirname, 'front-window-worker.cjs')), addonDir: unpacked(join(__dirname, '..', '..', 'node_modules', 'get-windows')), log });
  const skipped = createSkipCheck(() => skipList, { read: () => frontReader.read(), log });
  if (skipList.length > 0) void frontReader.read().catch(() => undefined); // starts the reader now, not at the first press
  const settingsService = createSettingsService({ path: settingsPath, warn: (m) => log(`settings: ${m}`) });
  /** The microphone test of the first run: about three seconds recorded, how loud each part was, and what the recogniser made of it (the words are shown to the person and never logged). */
  const runMicTest = async (): Promise<MicTestResult> => {
    try {
      await media.startMic();
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const clip = await media.stopMic();
      const levels = micLevels(clip.samples, clip.sampleRate);
      let heard = '';
      if (Math.max(0, ...levels) > 0.04 && speech) heard = (await speech.transcribe({ samples: clip.samples, sampleRate: clip.sampleRate }).catch(() => ({ text: '' }))).text.trim();
      return { ok: true, levels, heard };
    } catch {
      media.abortMic();
      return { ok: false, message: 'The microphone could not be used. Check that Windows allows it, or choose another in Settings.' };
    }
  };
  const visualTour = createVisualTourWindow({
    samplesDir: join(app.getAppPath(), 'samples', 'scenes'),
    page: join(__dirname, '..', 'tour', 'index.html'),
    preload: join(__dirname, 'visual-tour-preload.cjs'),
    overlayPage: join(__dirname, '..', 'overlay', 'index.html'),
    overlayPreload: preload,
  });
  // Updates: only the installed app of a normal launch looks (a source run, a check run or a hidden one never does). It says so quietly in the
  // tray and the settings window, and downloads only on the person's yes; never while a question is being asked or answered.
  let updatesOn = settings.checkForUpdates;
  const updater = app.isPackaged && !isCheckRun(options) && !options.hidden
    ? createUpdater({
      current: app.getVersion(),
      dir: join(app.getPath('userData'), 'updates'),
      enabled: () => updatesOn,
      busy: () => session?.busy() === true,
      // The installer is the app's own electron-builder one: silent, then it starts the new version (this process quits at once so it can replace the files).
      runInstaller: (file) => {
        const child = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', (error) => log(`the update installer could not be started: ${error.message}`));
        child.unref();
      },
      quit: () => quit(),
      onChange: (status) => {
        if (status.kind !== lastUpdateKind) {
          lastUpdateKind = status.kind;
          if (status.kind === 'available') log(`an update is available: ${status.release.version}`);
          tray?.refresh();
        }
      },
    })
    : undefined;
  let lastUpdateKind = 'idle';
  const askInstall = async (): Promise<void> => {
    const status = updater?.status();
    if (!updater || !status || (status.kind !== 'available' && status.kind !== 'failed')) return;
    const answer = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Install and restart', 'Not now'],
      defaultId: 0,
      cancelId: 1,
      title: 'Talkthrough update',
      message: `Install Talkthrough ${status.release.version}?`,
      detail: 'Talkthrough will download the installer from GitHub, check it against the checksum published with the release, run it and start again.',
    });
    if (answer.response === 0) void updater.install();
  };
  const settingsWindow = createSettingsWindow({
    onVisualTour: () => visualTour.open(),
    ...(updater ? { updates: { view: () => viewOf(updater.status()), check: async () => viewOf(await updater.check(true)), install: async () => viewOf(await updater.install()) } } : {}),
    onSaved: (form) => {
      updatesOn = form.checkForUpdates;
      skipList = form.captureBlocklist;
      if (skipList.length > 0) void frontReader.read().catch(() => undefined);
    },
    preload: settingsPreload,
    page: settingsPage,
    firstRunPage,
    keys,
    speech: heardServiceForSettings,
    tools: async () => ({ ...findTools({ claudeCommand: settings.claudeCommand, codexCommand: settings.codexCommand }), apiKey: keys.has() }),
    devices: () => media.devices(),
    micTest: () => runMicTest(),
    modelLine: () => modelLine(settingsService.read()),
    onFirstRunDone: (restart) => {
      prefs.set({ firstRunDone: true });
      log(`first run done${restart ? ' (restarting for what was chosen)' : ''}`);
    },
    settings: settingsService,
    onRestart: () => {
      app.relaunch();
      quit();
    },
  });
  const chord = parseHotkey(settings.hotkey) ?? parseHotkey('right-ctrl+right-shift')!;

  /** One route's model, locked down the same way whichever it is; the detail pass uses the same code with its own choices. */
  const makeModel = (route: Route, name: string, effort: string, quick: boolean, chain = false): Model => {
    const made = makeRouteModel(route, name, effort, quick, chain);
    return observeModel(made, { ...(record ? { record } : {}), log }, quick ? (chain ? 'a step' : 'quick answer') : 'detail pass');
  };
  const makeRouteModel = (route: Route, name: string, effort: string, quick: boolean, chain = false): Model => route === 'claude'
    ? createClaudeModel({ model: name, effort, ...(chain ? { schema: sceneSchemaChain } : {}), ...(quick ? {} : { timeoutMs: DETAIL_TIMEOUT_MS }), ...(settings.claudeCommand ? { command: settings.claudeCommand } : {}) })
    : route === 'local'
      ? createLocalModel({ baseUrl: settings.localBaseUrl ?? DEFAULT_LOCAL_BASE_URL, model: name, ...(quick ? {} : { timeoutMs: DETAIL_TIMEOUT_MS }) })
      : route === 'openai'
      ? createOpenAIModel({
        apiKey: () => keys.load(),
        model: name,
        effort,
        ...(quick ? {} : { timeoutMs: DETAIL_TIMEOUT_MS }),
        ...(quick && settings.openaiServiceTier ? { serviceTier: settings.openaiServiceTier } : {}),
        ...(settings.openaiBaseUrl ? { baseUrl: settings.openaiBaseUrl } : {}),
      })
      : createCodexModel({ model: name, keepThread: quick, fast: quick && settings.codexFast, effort, log, ...(quick ? {} : { timeoutMs: DETAIL_TIMEOUT_MS }), ...(settings.codexCommand ? { command: settings.codexCommand } : {}) });
  // Which model writes which step (see model-plan.ts): step 1 by one route and model, the steps after it by the same or another. The Claude route can write
  // its answer a step to a call as the setting says; any route does so when a different model is named for the later steps.
  const plan = stepPlan(settings);
  const split = plan.split;
  /** Where a question's data goes, from the setup this run really has: the routes that write the answer, what hears the recording and what speaks the answer. Worded when asked. */
  const dataBadgeLine = (): string => dataBadge({ model: plan.first.route, laterRoute: plan.later?.route, hearing, voice: serverBridge ? 'server' : speaking ? 'system' : 'none', detailRoute: settings.detailRoute, backendUrl: settings.backendUrl, openaiBaseUrl: settings.openaiBaseUrl }).line;
  const firstModel = makeModel(plan.first.route, plan.first.name, settings.effort, true, split === 'steps');
  const realModel = split === 'steps' && plan.later ? createStageModel(firstModel, makeModel(plan.later.route, plan.later.name, settings.effort, true, true)) : firstModel;
  // Recording (development): the answer can be written to a tape as it comes, or played back from one with its own timing.
  const quickModel: Model = options.replayAnswer ? replayModel(options.replayAnswer, log) : options.saveAnswer ? tapeModel(realModel, options.saveAnswer, log) : realModel;
  const model: Model = split === 'two' ? createTwoStepModel(quickModel, { log, early: process.env.EXPLAINER_TWO_EARLY === '1' /* tried, not yet a setting: see the Two Call note */ }) : split === 'steps' ? createStepByStepModel(quickModel, { log }) : quickModel;
  // The detail model starts only when the person first asks for more detail (nothing is launched for it before that).
  let detailModel: Model | undefined;
  const detailRoute = settings.detailRoute;
  const detail = detailRoute
    ? () => (detailModel ??= makeModel(detailRoute, settings.detailModel ?? (detailRoute === 'local' ? settings.localModel : DETAIL_MODELS[detailRoute]), settings.detailEffort ?? DETAIL_EFFORT, false))
    : undefined;
  model.warm?.().catch((error: unknown) => log(`model: ${error instanceof Error ? error.message : String(error)}`));
  log(`model ${model.id}`);

  const captureImage = options.captureImage ? readFileSync(options.captureImage) : null;
  let chordsDone = 0;
  /** Recording: the script is run once, after the first answer (a detail pass that follows reports again, and does not start it over). */
  let driven = false;
  let detailAsked = false;
  let answerEnded = false;
  let pageDone = false;
  const askDetail = (): void => {
    if (options.detailAfter === undefined || detailAsked || !answerEnded || !pageDone) return;
    detailAsked = true;
    setTimeout(() => void session?.detail(displayUnderPointer().id), options.detailAfter * 1000);
  };
  // Recording (development): the overlay window's picture goes to ffmpeg from the chord press; the file beside it says when it began.
  const recorder = options.record && options.ffmpeg && options.windowSize
    ? createRecorder({ source: () => overlays.frame(overlays.displayIds()[0] ?? -1), width: options.windowSize.width, height: options.windowSize.height, fps: options.recordFps, file: options.record, ffmpeg: options.ffmpeg, log })
    : null;
  if (options.record && !recorder) log('record: needs --ffmpeg <executable> and --window-size WxH');
  const loopback = options.recordAudio ? createLoopback(log) : null;
  let loopbackBegan: Promise<number> | undefined;
  const finishRun = (): void => {
    if (!recorder) return quit();
    void recorder.stop().then(async (first) => {
      const sound = loopback ? await loopback.stop().catch(() => null) : null;
      if (sound && options.recordAudio) writeFileSync(options.recordAudio, sound);
      const soundBegan = loopbackBegan ? await loopbackBegan.catch(() => undefined) : undefined;
      writeFileSync(`${options.record}.json`, JSON.stringify({ firstFrameEpoch: first, ...(soundBegan !== undefined ? { soundEpoch: soundBegan } : {}), appStartEpoch: Math.round(Date.now() - (performance.now() - startedAt)) }));
      quit();
    });
  };
  const drive: DriveStep[] | null = options.drive ? (JSON.parse(readFileSync(options.drive, 'utf8')) as DriveStep[]) : null;
  const frames = options.framesDir ? createFrameRecorder(options.framesDir, options.frameEveryMs, overlays, log) : null;

  const backend = settings.backendUrl ? createHttpBackend({ url: settings.backendUrl, ...(settings.backendTimeoutMs ? { timeoutMs: settings.backendTimeoutMs } : {}) }) : undefined;
  const pins = createPins({ dir: options.pinsDir ?? join(app.getPath('userData'), 'pins') });
  const prefs = createPrefs(join(app.getPath('userData'), 'prefs.json'));
  // Windows only, and only if the person has turned them on (both are off until they do); elsewhere, with a stand-in picture, or in a
  // browser window, marks snap to the picture alone and the app only points. One PowerShell helper serves both, started the first time
  // it is asked.
  const controlHelper = (settings.controlSnap || settings.guideNavigation) && !captureImage ? createHelper({ nav: settings.guideNavigation }) : undefined;
  const uia = controlHelper && settings.controlSnap ? createUiaReader({ helper: controlHelper }) : undefined;
  const navigator = controlHelper && settings.guideNavigation && navConsent ? createNavigator({ helper: controlHelper }) : undefined;
  // What the tray icon says follows what the page is told (status and notices); the tray exists a little later, so it is handed over then.
  let trayStatusTarget: { setState(state: TrayState): void } | undefined;
  const trayStatus = createTrayStatus((state) => trayStatusTarget?.setState(state));
  // The key hook (started further down) is counted, and restarted when an answer ends or when the system has had input the hook never heard.
  let hotkey: ReturnType<typeof startHotkey> | null = null;
  const stallMeter = createStallMeter();
  const hookCare = createHookCare({
    now: () => Date.now(),
    restart: () => {
      if (!hotkey) throw new Error('the key hook is not running');
      hotkey.restart();
    },
    quiet: () => !hotkey?.tracker.active,
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    stall: () => stallMeter.lap(),
    log,
  });
  session = createSession({
    skipped,
    ...(uia
      ? {
        controls: {
          read: async (displayId: number, signal?: AbortSignal) => {
            const display = screen.getAllDisplays().find((d) => d.id === displayId) ?? displayUnderPointer();
            const read = await uia.read(signal);
            return { boxes: toDisplayBoxes(read.controls, (p) => screen.screenToDipPoint(p), display.bounds), ms: read.ms, ...(read.why ? { why: read.why } : {}) };
          },
        },
      }
      : {}),
    pin: (input) => pins.save(input),
    pinScreenshot: () => prefs.get().pinScreenshot,
    ...(backend ? { backend } : {}),
    ...(detail ? { detailModel: detail } : {}),
    pointerDisplayId: () => displayUnderPointer().id,
    media: {
      startMic: () => media.startMic(),
      stopMic: () => media.stopMic(),
      abortMic: () => media.abortMic(),
      capture: async (displayId) => {
        if (await skipped()) throw new Error('the window in front is not to be looked at (the list of windows to skip)');
        const display = screen.getAllDisplays().find((d) => d.id === displayId) ?? displayUnderPointer();
        // A stand-in picture goes through the same page as a real grab, so a pen crop works the same way.
        const refusal = realScreenRefusal(options);
        if (!captureImage && refusal) throw new Error(refusal);
        const c = captureImage ? await media.captureFromImage(display, captureImage, settings.screenshotEdge) : await shield.around((settled) => media.capture(display, settings.screenshotEdge, settled));
        if (options.saveCapture) writeFileSync(options.saveCapture, Buffer.from(c.screenshot.base64, 'base64'));
        log(`screenshot ${c.screenshot.width}x${c.screenshot.height} (display ${c.nativeWidth}x${c.nativeHeight}) grabbed in ${c.ms} ms`);
        return c;
      },
      release: (grabId) => media.release(grabId),
      crop: async (grabId, box) => {
        const c = await media.crop(grabId, box);
        if (c && options.savePen) {
          mkdirSync(options.savePen, { recursive: true });
          writeFileSync(join(options.savePen, 'picture-crop.png'), Buffer.from(c.base64, 'base64'));
        }
        return c;
      },
      compose: async (grabId, strokes) => {
        const c = await media.compose(grabId, strokes, settings.screenshotEdge);
        if (options.savePen) {
          mkdirSync(options.savePen, { recursive: true });
          writeFileSync(join(options.savePen, 'pen-full.png'), Buffer.from(c.screenshot.base64, 'base64'));
          c.focus.forEach((f, k) => writeFileSync(join(options.savePen as string, `pen-crop${c.focus.length > 1 ? `-${k + 1}` : ''}.png`), Buffer.from(f.crop.base64, 'base64')));
        }
        log(`pen: ${strokes.length} stroke(s), full ${c.screenshot.width}x${c.screenshot.height}, ${c.focus.map((f) => `${f.kind} crop ${f.crop.width}x${f.crop.height} (box ${Math.round(f.box.x)},${Math.round(f.box.y)} ${Math.round(f.box.w)}x${Math.round(f.box.h)})`).join('; ')}`);
        return c;
      },
    },
    guide: {
      // A fresh look at the screen for the guide: the frame is let go at once (only the picture and its grid are kept).
      capture: async (displayId) => {
        if (await skipped()) throw new Error('the window in front is not to be looked at (the list of windows to skip)');
        const display = screen.getAllDisplays().find((d) => d.id === displayId) ?? displayUnderPointer();
        const refusal = realScreenRefusal(options);
        if (!captureImage && refusal) throw new Error(refusal);
        const c = captureImage ? await media.captureFromImage(display, captureImage, settings.screenshotEdge) : await shield.around((settled) => media.capture(display, settings.screenshotEdge, settled));
        media.release(c.grabId);
        return { screenshot: c.screenshot, grid: gridOf(c.screenshot) };
      },
      readWindow: async () => {
        const window = await frontReader.read();
        return window ? { ...(window.id !== undefined ? { id: window.id } : {}), ...(window.bounds ? { bounds: window.bounds } : {}) } : null;
      },
      gridOf,
      listen: (_displayId, listener) => {
        // Screen pixels from the hook, on the 0..1000 scale of the display they landed on.
        const clickOf = (p: { x: number; y: number; button?: number }): Click => {
          const dip = screen.screenToDipPoint(p);
          const d = screen.getDisplayNearestPoint(dip);
          return { x: ((dip.x - d.bounds.x) / d.bounds.width) * 1000, y: ((dip.y - d.bounds.y) / d.bounds.height) * 1000, displayId: d.id, ...(p.button !== undefined ? { button: p.button } : {}) };
        };
        const onGuideTarget = (p: { x: number; y: number }): boolean => {
          const dip = screen.screenToDipPoint(p), d = screen.getDisplayNearestPoint(dip);
          return overlays.isGuideTargetAt(d.id, dip.x, dip.y);
        };
        return watchGuideInput({
          down: (p) => { if (onGuideTarget(p)) listener.down(clickOf(p)); else listener.outside?.(clickOf(p)); },
          up: (p) => { if (onGuideTarget(p)) listener.up(clickOf(p)); else listener.cancelClick?.(); },
          escape: () => listener.escape(), key: () => listener.key?.(), wheel: () => listener.wheel?.(),
        });
      },
      ...(navigator && navConsent
        ? {
          navigation: createGuideNavigation({
            navigator,
            consent: navConsent,
            toScreen: (displayId, p) => {
              const d = screen.getAllDisplays().find((x) => x.id === displayId);
              return d ? screen.dipToScreenPoint({ x: d.bounds.x + (p.x / 1000) * d.bounds.width, y: d.bounds.y + (p.y / 1000) * d.bounds.height }) : null;
            },
            pointer: () => screen.getCursorScreenPoint(),
            log,
          }),
        }
        : {}),
    },
    setPen: (displayId) => overlays.setPen(displayId),
    penFlush: true,
    speech,
    model: () => model,
    send: (displayId, message) => {
      trayStatus.feed(message);
      if (message.kind === 'end' && hotkey) hookCare.answerEnded();
      if (options.logSteps && message.kind === 'step') log(`step ${JSON.stringify(message.step)}`);
      if (options.logSteps && message.kind === 'step-open') log(`step-open ${JSON.stringify(message.say)}`);
      if (options.logSteps && message.kind === 'action') log(`action ${JSON.stringify(message.action)}`);
      if (message.kind === 'consent') {
        if (message.text === null) consentCard?.hide();
        else consentCard?.show(displayId, message.text);
        return;
      }
      overlays.send(displayId, message);
    },
    log,
    ...(record ? { record } : {}),
    ...(voiceWaker ? { wakeVoice: () => voiceWaker.wake() } : {}),
    logText: options.logSteps,
    dataBadge: dataBadgeLine,
    micWindowMs: settings.micWindowMs,
    onReport: (report) => {
      if (!options.exitAfterChord && options.detailAfter === undefined) return;
      if (report.endMs === undefined && !report.error) return;
      if (reported.has(report)) return;
      reported.add(report);
      // Checks: ask for more detail once, a while after the page has finished showing the first answer (where its button appears).
      if (options.detailAfter !== undefined && !report.detail && !report.error) {
        answerEnded = true;
        askDetail();
      }
      if (options.exitAfterChord && ++chordsDone >= options.exitAfterChord && !(drive && driven)) {
        if (drive && !report.error) {
          driven = true;
          // Recording: a while after the answer, the scripted mouse (turn the model, Explode, Cut), then the settle, then the end.
          setTimeout(() => {
            const id = overlays.displayIds()[0] ?? -1;
            void runDrive({ input: (e) => overlays.input(id, e), press: (name) => overlays.press(id, name === 'cut' ? 'cut' : name === 'detail' ? 'detail' : 'explode'), rectOf: (name) => overlays.rectOf(id, name) }, drive, log)
              .catch((e: unknown) => log(`drive: ${String(e)}`))
              .then(() => setTimeout(finishRun, options.settleSeconds * 1000));
          }, options.driveAfter * 1000);
        } else setTimeout(finishRun, (report.error ? 3 : options.settleSeconds) * 1000);
      }
    },
  });
  media.onStarted = () => session?.micStarted();
  // The microphone the person chose; if it has gone the system default records, and they are told once.
  if (settings.microphone) media.setMicrophone(settings.microphone);
  media.onMicFallback = () => overlays.send(displayUnderPointer().id, { kind: 'notice', text: 'The microphone you chose is not available, so the system default is used.', level: 'info' });
  const reported = new WeakSet<object>();

  const playSample = (displayId: number) => {
    const sample = samples.next();
    if (!sample) return log('no sample scenes found');
    log(`playing sample ${sample.name} (turn ${sample.turn}, ${sample.scene.steps.length} steps, ${sample.issues} validator notes)`);
    overlays.send(displayId, { kind: 'play', scene: sample.scene, turn: sample.turn });
  };

  const quit = () => {
    if (quitting) return;
    quitting = true;
    updater?.stop();
    hotkey?.stop();
    frames?.stop();
    session?.dispose();
    controlHelper?.stop();
    consentCard?.dispose();
    overlays.setPen(null);
    overlays.dispose();
    media.dispose();
    settingsWindow.dispose();
    visualTour.dispose();
    frontReader.dispose();
    trayStatus.dispose();
    tray.destroy();
    // Let the model's process end (and its working folder go) before we leave, but never hang on it.
    void Promise.race([Promise.all([model.close?.(), detailModel?.close?.(), speechService.engine.close?.()]), new Promise((r) => setTimeout(r, 3000))]).finally(() => app.exit(0));
  };
  let quitting = false;
  const tray = createTray({
    onQuit: quit,
    onClear: () => {
      overlays.clearAll();
      session?.reset();
    },
    onVisualTour: () => visualTour.open(),
    onCredits: () => {
      const source = join(__dirname, '..', 'CREDITS.md');
      if (!existsSync(source)) return;
      void dialog.showSaveDialog({ title: 'Save the 3D model credits', defaultPath: 'Talkthrough-model-credits.md', filters: [{ name: 'Markdown', extensions: ['md'] }] }).then((r) => {
        if (!r.canceled && r.filePath) copyFileSync(source, r.filePath);
      });
    },
    onPlaySample: () => playSample(screen.getPrimaryDisplay().id),
    onSettings: () => settingsWindow.open(),
    dataBadge: dataBadgeLine,
    hotkeyLabel: chord.label,
    ...(updater ? { updateItem: () => { const line = trayLine(updater.status()); return line ? { ...line, click: () => void askInstall() } : null; } } : {}),
    onPin: () => session?.pin(displayUnderPointer().id),
    onOpenPins: () => {
      mkdirSync(pins.dir, { recursive: true });
      void shell.openPath(pins.dir);
    },
    pinScreenshot: () => prefs.get().pinScreenshot,
    onPinScreenshot: (on) => prefs.set({ pinScreenshot: on }),
    ...(navConsent
      ? {
        guideActions: {
          paused: () => navConsent.paused(),
          setPaused: (on: boolean) => navConsent.setPaused(on),
          asking: () => navConsent.pending(),
          answer: (yes: boolean) => void navConsent.answer(yes),
        },
      }
      : {}),
  });
  navConsent?.onChange(() => tray.refresh());
  trayStatusTarget = tray;
  trayRefresh = () => tray.refresh();
  tray.refresh(); // the hearing may have been found before the tray existed

  if (!options.noHotkey) {
    try {
      hotkey = startHotkey({
        arm: () => session?.arm(),
        cancel: () => session?.cancel(),
        start: () => {
          log('chord pressed');
          if (loopback && !loopbackBegan) loopbackBegan = loopback.start();
          recorder?.start();
          session?.start();
          overlays.refreshEscape();
          if (options.fakeStroke) {
            const strokes = options.fakeStroke;
            const displayId = displayUnderPointer().id;
            strokes.forEach((points, k) => setTimeout(() => session?.stroke(displayId, { id: k + 1, points, done: true }), 300 + 60 * k));
          }
        },
        stop: () => {
          frames?.start();
          session?.stop();
        },
      }, chord, () => pressEscape(), (type) => { const kind = kindOfEvent(type); if (kind) hookCare.note(kind); });
      const watchdog = setInterval(() => hookCare.check(), 10_000);
      watchdog.unref();
      powerMonitor.on('resume', () => hookCare.rearm('the computer woke'));
      powerMonitor.on('unlock-screen', () => hookCare.rearm('the screen was unlocked'));
    } catch (error) {
      log(`the key hook could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  log(hotkey ? `ready: hold ${chord.label}` : 'ready (hotkey off)');
  updater?.start();
  // A first run (no settings file yet and the window never finished), or one asked for: the window that explains the keys and sets up hearing and answers.
  if (options.firstRun || (!isCheckRun(options) && !options.hidden && !prefs.get().firstRunDone && !existsSync(settingsPath))) settingsWindow.openFirstRun();

  if (options.playSample) playSample(screen.getPrimaryDisplay().id);
  if (options.selfChord) {
    // Check only: make the chord by feeding the app's own chord tracker, the path the key hook calls; nothing is sent to the system.
    const press = (holdMs: number) => {
      if (hotkey) pressChord(hotkey.tracker, chord, holdMs);
      else log('self-chord: the key hook is not running, so there is no chord tracker to feed');
    };
    // One press per question asked for (two by default); a further press would stop an answer still arriving.
    const presses = options.detailAfter !== undefined ? 1 : options.exitAfterChord || 2;
    for (let i = 0; i < presses; i++) setTimeout(() => press(options.chordHoldMs), 2500 + i * (options.chordHoldMs + options.selfChordGapMs));
  }
  if (options.maxSeconds) setTimeout(quit, options.maxSeconds * 1000);
}

main().catch((error) => {
  console.error(`[talkthrough] ${error instanceof Error ? error.message : String(error)}`);
  app.exit(1);
});
