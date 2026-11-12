// The contract between the main process and the overlay renderer. Main validates a scene
// (src/scene) before it sends it; the renderer draws what it is given and nothing else.
// The preload script exposes `window.talkthrough` (TalkthroughApi) to the overlay page.

import type { VoiceEvent } from '../adapters/http-voice.ts';
import type { Action, Scene, Step } from '../scene/types.ts';
import type { SaveResult, SettingsForm } from './settings-form.ts';

export const CHANNEL = {
  /** main -> overlay: which display this overlay covers. Sent after `ready`, and again if it changes. */
  display: 'tt:display',
  /** main -> overlay: a SceneMessage. */
  scene: 'tt:scene',
  /** overlay -> main: the page has loaded and wants its DisplayInfo. */
  ready: 'tt:ready',
  /** overlay -> main: boolean, the pointer is over something the user can drag (the 3D panel). Repeated while true; if it stops, main lets clicks through again. */
  interactive: 'tt:interactive',
  /** overlay -> main: boolean, the user pressed on the 3D model (true: take the keyboard, so a key such as E reaches it) or let go of it (false). */
  engage: 'tt:engage',
  /** overlay -> main: boolean, a drawing of an answer is up (true; repeated while it is) or gone (false). While it is, the Escape key is ours (main/escape.ts). */
  showing: 'tt:showing',
  /** The renderer's current visible interaction regions. */
  visibleRegions: 'tt:visible-regions',
  /** A follow-up recording control was pressed. */
  followup: 'tt:followup',
  /** Pointer capture is held through an owned press and its release. */
  pointerHeld: 'tt:pointer-held',
  modelHit: 'tt:model-hit',
  guideReady: 'tt:guide-ready',
  /** overlay -> main: the token of a `seek` whose frame is now painted. */
  rendered: 'tt:rendered',
  /** overlay -> main: the played scene has finished (all steps spoken and drawn). */
  done: 'tt:done',
  /** overlay -> main: the user clicked the escalation offer. */
  offer: 'tt:offer',
  /** overlay -> main: where the page's buttons are now (so a catcher can be laid over each; see main/button-catchers.ts). */
  buttons: 'tt:buttons',
  /** overlay -> main: the user clicked "More detail": ask the detail model for a richer version of the scene on screen. */
  detail: 'tt:detail',
  /** overlay -> main: say these words ({ id, text, via? }) with the voice server, or with the system voice made by main when via is 'system'; the audio comes back as `voiceEvent`s with the same id. */
  voiceSpeak: 'tt:voice-speak',
  /** overlay -> main: stop speaking request `id`. */
  voiceCancel: 'tt:voice-cancel',
  /** main -> overlay: one piece of the audio of request `id` (a VoiceEvent). */
  voiceEvent: 'tt:voice-event',
  /** overlay -> main: a piece of a pen stroke (Stroke), streamed as the pointer moves while the pen is on. */
  stroke: 'tt:stroke',
  /** overlay -> main: all pieces for this pen attempt have been sent. */
  penFlushed: 'tt:pen-flushed',
  /** overlay -> main: the person right-clicked while the pen was on (`false`: the question is cancelled) and later let the button go (`true`). */
  cancel: 'tt:cancel',
  /** overlay -> main: a Milestone, for latency measurement (the first mark drawn or word spoken of a live turn). */
  milestone: 'tt:milestone',
  /** overlay -> main: the person pressed a button the app put on a notice or on a words-only answer (see PageAction). */
  action: 'tt:action',
} as const;

/** What a button on the page asks main to do. 'settings' and 'hearing' open the settings window (hearing: at the Hearing section); 'copy' puts the text on the clipboard; 'pin' is the tray's "Pin this answer". */
export type PageAction = { what: 'settings' | 'hearing' | 'pin' } | { what: 'copy'; text: string };

/** A frame grab can show the model as a person has left it: turned, zoomed or opened. Camera angles in degrees, explode 0 closed to 1 open; any left out stay as the scene has them. */
export type SeekView = { az?: number; el?: number; zoom?: number; explode?: number };
/** Observed at a requested capture acknowledgement; null camera means no drawn stage. */
export type CaptureMetadata = { seekClock: number; camera: { az: number; el: number; zoom: number } | null; worldCamera: { position: [number, number, number]; quaternion: [number, number, number, number] } | null };

/** Part of one pen stroke: points are appended per id; coordinates run 0..1000 across the whole overlay window. */
export type Stroke = { id: number; points: Array<[number, number]>; done: boolean; attemptId?: number; /** The stroke `id` was taken back (undo): drop it, with its points, from what is sent to the model. */ removed?: true };

/** Maximum post-release window for pen pieces and the renderer's flush acknowledgement. */
export const PEN_FLUSH_GRACE_MS = 500;

/** A scene finished and, after this long with no new question, the page fades it out by itself. */
export const FADE_AFTER_MS = 12_000;

/** The first thing the user could see or hear of a live turn; `at` is epoch milliseconds (Date.now()). */
export type Milestone = { what: 'first-mark' | 'first-word'; at: number };

export type DisplayInfo = {
  id: number;
  /** The display in device-independent pixels; the overlay window covers exactly this. */
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  /** For development and frame grabs only: an image file URL to show behind the drawing. */
  backdrop?: string;
  /** For development runs only: speak nothing (use a silent voice). */
  silent?: boolean;
  /** A detail model is set up: the page may offer "More detail" beside a finished model. */
  detail?: boolean;
  /** A voice server is set up: the page speaks with it, and with the system voice when it is down or slow (see adapters/fallback-voice.ts). */
  voice?: {
    firstAudioMs: number;
    cooldownMs: number;
    /** A voice server is set up (absent counts as yes). False: only the system voice made by main (see main/system-voice.ts) is used, through the chosen speaker. */
    server?: boolean;
    /** The system voice is also made by main (the words go to a PowerShell speech child and come back as audio), so it plays through the chosen speaker. */
    system?: boolean;
  };
  /** What an answer's words are given as (settings): the page shows them as captions, and with 'text' speaks nothing and keeps each step up for its reading time. Absent: voice only. */
  captions?: 'voice' | 'text' | 'both';
  /** The output device the person chose (a Web Audio sink id); absent: the system's default. Every voice plays through it (the page falls back to the default if the device has gone). */
  speaker?: string;
};

/**
 * Scene coordinates (0..1000 per axis) map across the whole overlay window, which covers the
 * display that was captured, so the renderer needs no other mapping.
 */
export type SceneMessage =
  /**
   * Play a validated scene in real time, speaking each step. Turn 1 starts a fresh scene (anything
   * drawn before is removed first); a later turn continues the same scene, so ids from earlier turns
   * stay reachable and what is on screen stays.
   */
  | { kind: 'play'; scene: Scene; turn: number }
  /** Remove everything drawn and stop speaking. */
  | { kind: 'clear' }
  /** Escape: stop speaking now, and let the drawing fade away quickly and go. */
  | { kind: 'dismiss' }
  /**
   * Frame grabs: stop the clock and draw the scene as it is `t` seconds into step `step`
   * (earlier steps complete), with no speech. Once painted, answer with `rendered(token)`.
   * Still captures use `cameraFit: instant`; omitted preserves the per-frame glide for clips.
   */
  | { kind: 'seek'; scene: Scene; step: number; t: number; token: number; view?: SeekView; captureMetadata?: true; cameraFit?: 'instant' }
  /**
   * Live turns, while a model is still writing. `begin` starts a turn (1 = fresh scene, later = continues),
   * each `step` is one validated step to append (the first starts at once, the rest queue behind it), and
   * `end` says no more steps are coming; `escalate` (validated text) is offered once the last step is done.
   */
  /**
   * The image being explained (a data URL of the screenshot the model was given), sent just before a
   * live turn's first step, for actions that crop a region of it. Held in memory by the page and replaced
   * by the next one; never written anywhere.
   */
  | { kind: 'screenshot'; url: string }
  /**
   * The real controls (buttons, tabs, menu items, fields) of the window in front, as boxes on the 0..1000 scale of the
   * display, read from the system's accessibility tree. Sent after the `screenshot` they belong to, and only if the
   * read finished and found some; the next `screenshot` drops them. Marks near one are put exactly on it.
   */
  | { kind: 'controls'; boxes: { x: number; y: number; w: number; h: number; kind: string }[] }
  /**
   * The pen: while on (the chord is held, on the display under the pointer) the window takes mouse
   * input and the page draws what the user drags as a visible stroke, reporting it with `stroke`.
   * The stroke stays until the first `step` of the answer arrives, then fades; a new `pen on` removes it.
   */
  | { kind: 'pen'; on: boolean; attemptId?: number }
  | { kind: 'model-hit-query'; x: number; y: number; revision: number }
  | { kind: 'guide-arm'; token: number }
  /**
   * A streamed turn begins. `detail` marks the detail pass: a richer version of the scene already on screen is
   * coming, so nothing is cleared (whatever `turn` says), nothing is spoken, and an object whose id is on screen is
   * replaced in place by the one that arrives.
   */
  | { kind: 'begin'; turn: number; detail?: true; /** The question asked, for the small heading of a words-only answer (cut to 160 characters). */ question?: string }
  | { kind: 'step'; step: Step }
  /**
   * A step arriving piece by piece, as the model writes it: `step-open` brings its words (spoken at once, and
   * the step's clock starts with them), each `action` is one validated action to add to the open step (drawn
   * the moment it arrives, with its own build-in motion), and `step-close` says the step is whole. The step
   * is the unit of timing: the next step starts only once this one is closed, spoken and drawn.
   */
  | { kind: 'step-open'; say: string }
  | { kind: 'action'; action: Action }
  | { kind: 'step-close' }
  /** The person pressed E while the pointer is on the model they pressed on: open or close it. */
  | { kind: 'toggle-explode' }
  | { kind: 'end'; escalate?: string }
  /**
   * hush: the chord was made, stop any speech still going now (marks stay; no cue);
   * listening: recording has really started (show the cue, with `badge`, the short line that says where the question's data goes);
   * working: released, waiting for the first step; detail: a richer version of the scene is being written
   * (shown quietly; nothing is hidden); idle: hide the cue and the indicator;
   * waiting: a guide step is shown and the app waits for the person's click; checking: the click came and the screen is being looked at.
   */
  | { kind: 'status'; status: 'hush' | 'listening' | 'working' | 'backend' | 'detail' | 'waiting' | 'checking' | 'idle'; badge?: string }
  /** A short line that normally fades by itself; an incomplete-answer warning stays until dismissed or the next turn. */
  | { kind: 'notice'; text: string; level: 'info' | 'error' | 'warning'; /** Keep an incomplete-answer warning until dismissed or the next turn, even through long narration. */ persistent?: true; /** A button on the notice that fixes what it says: 'hearing' (Set up hearing) or 'settings' (Open Settings). */ action?: 'hearing' | 'settings' }
  /** The app asks whether it may act for the person (main shows a card of its own with a Yes and a No); null takes the question away. */
  | { kind: 'consent'; text: string | null }
  /** A catcher over one of the page's buttons was pressed (a click that came with no mouse move before it): do what the button does. */
  | { kind: 'press'; id: string };


/** What the hidden audio page records while the chord is held: mono, 16 kHz, floats in -1..1. */
export type MicResult = { samples: Float32Array; sampleRate: 16000; durationMs: number; startLatencyMs: number };

/** What the hidden media page grabs of a screen: one frame, scaled, as PNG bytes. */
/** Compose request: draw strokes onto the frame grabbed under id `grab`, and crop around them from the full-resolution frame. */
export type ComposeRequest = {
  id: number;
  grab: number;
  maxEdge: number;
  cropEdge: number;
  strokes: Array<Array<[number, number]>>;
  /** Instead of strokes: just these parts of the frame (0..1000 boxes), cropped at full resolution, with nothing drawn (see ComposeResult.marks, kind 'picture'). */
  boxes?: Array<{ x: number; y: number; w: number; h: number }>;
  /** With boxes: draw a lettered and numbered grid on each cut (columns A.., rows 1..), see pen-grid.ts. */
  grid?: boolean;
};
export type ComposeResult = {
  id: number;
  /** The screenshot with the strokes drawn on it (absent when only boxes were cropped). */
  full?: { png: Uint8Array; width: number; height: number };
  /**
   * One entry for each mark the person made (up to three, in the order drawn): a higher-resolution crop of what the mark is on, without the
   * strokes, the crop's box on the 0..1000 scale of the full screenshot, and what kind of mark it was.
   */
  marks: Array<{ png: Uint8Array; width: number; height: number; box: { x: number; y: number; w: number; h: number }; kind: 'circle' | 'underline' | 'arrow' | 'picture'; loops?: number; open?: boolean; grid?: { cols: number; rows: number } }>;
};
/** Checks only: decode this PNG as if it had been grabbed from a screen. */
export type UseImageRequest = { id: number; png: Uint8Array; maxEdge: number };

export type GrabRequest = { id: number; sourceId: string; maxEdge: number; nativeWidth: number; nativeHeight: number };
export type FrameResult = { id: number; png: Uint8Array; width: number; height: number; nativeWidth: number; nativeHeight: number; ms: number };

export const AUDIO_CHANNEL = {
  start: 'tt:mic-start',
  /** main -> page: stop and decode the clip. */
  stop: 'tt:mic-stop',
  /** main -> page: stop and throw the clip away. */
  abort: 'tt:mic-abort',
  result: 'tt:mic-result',
  error: 'tt:mic-error',
  /** page -> main: the recorder has really started. */
  started: 'tt:mic-started',
  /** main -> page: grab one frame of the screen the display-media handler is set to. */
  grab: 'tt:cap-grab',
  frame: 'tt:cap-frame',
  frameError: 'tt:cap-error',
  compose: 'tt:cap-compose',
  composed: 'tt:cap-composed',
  composeError: 'tt:cap-compose-error',
  useImage: 'tt:cap-use-image',
  release: 'tt:cap-release',
  /** main -> page: list the audio devices (request id); page -> main: the list. */
  listDevices: 'tt:audio-devices-list',
  devices: 'tt:audio-devices',
  /** page -> main: the microphone that was chosen could not be opened, so the default was used. */
  micFallback: 'tt:mic-fallback',
} as const;

export interface TalkthroughAudioApi {
  /** Recording starts; `deviceId` is the microphone the person chose (absent or empty: the system default). */
  onStart(listener: (deviceId?: string) => void): void;
  onListDevices(listener: (requestId: number) => void): void;
  devices(requestId: number, list: DeviceList): void;
  /** The chosen microphone is not there: the default was used instead. */
  micFallback(): void;
  onStop(listener: () => void): void;
  onAbort(listener: () => void): void;
  onGrab(listener: (request: GrabRequest) => void): void;
  result(result: MicResult): void;
  error(message: string): void;
  started(): void;
  frame(result: FrameResult): void;
  frameError(id: number, message: string): void;
  onCompose(listener: (request: ComposeRequest) => void): void;
  composed(result: ComposeResult): void;
  composeError(id: number, message: string): void;
  onUseImage(listener: (request: UseImageRequest) => void): void;
  /** The question is over: close the full-resolution frame held under this grab id. */
  onRelease(listener: (grabId: number) => void): void;
}

/** The settings window. The API key only ever travels page -> main; the other settings are checked by main before they are written. */
export const SETTINGS_CHANNEL = {
  visualTour: 'tt:settings-visual-tour',
  status: 'tt:key-status',
  save: 'tt:key-save',
  clear: 'tt:key-clear',
  get: 'tt:settings-get',
  put: 'tt:settings-put',
  restart: 'tt:settings-restart',
  speechStatus: 'tt:speech-status',
  speechInstall: 'tt:speech-install',
  speechCancel: 'tt:speech-cancel',
  speechRemove: 'tt:speech-remove',
  speechProgress: 'tt:speech-progress',
  /** "Test connection" for the local model: { baseUrl, model } -> LocalTest. */
  testLocal: 'tt:local-test',
  /** The microphones and speakers the system lists. */
  devices: 'tt:devices',
  /** First-run window: what it needs to show, a short microphone test, and "done". */
  firstRun: 'tt:first-run',
  micTest: 'tt:mic-test',
  tools: 'tt:tools',
  firstRunDone: 'tt:first-run-done',
  /** main -> settings page: scroll to this section (the Hearing section, from "Set up hearing"). */
  focus: 'tt:settings-focus',
  /** Updates: where it stands, look now, and (on the person's yes) download and install. Each answers with an UpdateView. */
  updateStatus: 'tt:update-status',
  updateCheck: 'tt:update-check',
  updateInstall: 'tt:update-install',
} as const;

/** What the settings page is told about updates. */
export type UpdateView = {
  kind: 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'failed';
  /** The version that is running. */
  current: string;
  /** The newer version, when one is offered. */
  version?: string;
  /** The release's page on GitHub. */
  page?: string;
  received?: number;
  total?: number;
  message?: string;
  /** When the last look was made (milliseconds since 1970). */
  checkedAt?: number;
};

/** One device the system lists. `id` is what is stored and handed back to getUserMedia or setSinkId. */
export type AudioDevice = { id: string; name: string };
export type DeviceList = { microphones: AudioDevice[]; speakers: AudioDevice[] };
/** What the first-run window asks of a short microphone test: the level of each fifth of a second (0..1) and what was heard (empty when nothing was), or why it failed. */
export type MicTestResult = { ok: true; levels: number[]; heard: string } | { ok: false; message: string };
/** The tools found on this computer for answering (a program on the PATH, a key saved); no key or sign-in file is opened. */
export type ToolsFound = { claude: boolean; codex: boolean; apiKey: boolean };
export type FirstRunInfo = { form: SettingsForm; line: string; tools: ToolsFound };

/** How a question is heard, as the settings page is told (see src/main/speech-service.ts). */
export type SpeechInfo = {
  order: string[];
  server: boolean;
  windows: boolean;
  whisper: { installed: boolean; model?: string };
  installing: boolean;
  /** What a download would fetch, so the page can say it before the person says yes. */
  offer: { tag: string; program: { name: string; bytes: number; from: string }; models: Array<{ name: string; label: string; bytes: number; from: string }> };
};
export type SpeechProgress = { step: 'program' | 'unpack' | 'model'; received: number; total: number };

export interface TalkthroughSettingsApi {
  /** Whether a key can be stored here, and whether one is saved. Never the key. */
  status(): Promise<{ available: boolean; saved: boolean }>;
  save(key: string): Promise<{ ok: true } | { ok: false; message: string }>;
  clear(): Promise<void>;
  /** The settings as the file says now, and the words for the keys the chord is made of. */
  load(): Promise<SettingsForm>;
  /** Checks and writes the settings; nothing is written if a value is refused. */
  store(form: SettingsForm): Promise<SaveResult>;
  /** Quits and starts Talkthrough again, so saved settings take effect. */
  restart(): void;
  /** How a question is heard now, and what better hearing would download. */
  speech(): Promise<SpeechInfo>;
  /** The person said yes: download whisper.cpp and the named model. Progress comes to `onSpeechProgress`; the answer says whether it worked. */
  installSpeech(model: string): Promise<{ ok: true } | { ok: false; message: string }>;
  cancelSpeech(): void;
  removeSpeech(): Promise<void>;
  onSpeechProgress(listener: (progress: SpeechProgress) => void): void;
  /** "Test connection": is the local model server there, does it list the model, does it take a picture. */
  testLocal(baseUrl: string, model: string): Promise<{ ok: boolean; message: string }>;
  /** The microphones and speakers the system lists (the first of each is the system default; `id` '' stands for it). */
  devices(): Promise<DeviceList>;
  /** First run only: the settings, the line that says what answers will use, and the tools found. */
  firstRun(): Promise<FirstRunInfo | null>;
  /** Opens the offline visual explorer without changing setup. */
  openVisualTour(): void;
  /** A short test: record about three seconds, then say how loud it was and what was heard. */
  micTest(): Promise<MicTestResult>;
  tools(): Promise<ToolsFound>;
  /** First run is over: remember it. `restart`: the choices need the app started again. */
  firstRunDone(restart: boolean): void;
  /** Main asks the page to show a section (it is the Hearing section after "Set up hearing"). */
  onFocus(listener: (section: string) => void): void;
  /** Where updates stand; null when the app has no updater. */
  updateStatus(): Promise<UpdateView | null>;
  /** Look for a newer version now. */
  updateCheck(): Promise<UpdateView | null>;
  /** The person said yes: download the installer, check it against the release checksum, run it and restart. */
  updateInstall(): Promise<UpdateView | null>;
}

export interface TalkthroughApi {
  /** The voice server's audio, through main (only when DisplayInfo says there is one). */
  voice: {
    speak(id: number, text: string, via?: 'system'): void;
    cancel(id: number): void;
    onEvent(listener: (id: number, event: VoiceEvent) => void): void;
  };
  /** Tell main the page is ready; main answers with onDisplay. */
  ready(): void;
  onDisplay(listener: (display: DisplayInfo) => void): void;
  onScene(listener: (message: SceneMessage) => void): void;
  /** True while the pointer is over the draggable 3D panel; main stops clicks passing through. */
  setInteractive(over: boolean, region?: { x: number; y: number; w: number; h: number }): void;
  /** True after the user presses on the 3D model, so the window takes the keyboard; false when they leave it. */
  engage(on: boolean): void;
  /** A drawing of an answer is up (true, repeated while it is) or gone (false). */
  showing(on: boolean): void;
  visibleRegions(snapshot: unknown): void;
  followup(command: 'start' | 'send' | 'cancel' | 'dismiss'): void;
  pointerHeld(on: boolean): void;
  modelHit(result: { x: number; y: number; revision: number; hit: boolean }): void;
  guideReady(token: number, revision: number): void;
  rendered(token: number, metadata?: CaptureMetadata): void;
  done(): void;
  /** The user clicked the escalation offer. */
  offer(): void;
  /** Where the page's buttons are (id, and a rectangle in page pixels); sent when they change. */
  buttons(list: Array<{ id: string; x: number; y: number; w: number; h: number }>): void;
  /** The user clicked "More detail". */
  detail(): void;
  /** A piece of a pen stroke, while the pen is on. */
  stroke(stroke: Stroke): void;
  penFlushed?(attemptId: number): void;
  /** A right click while the pen is on cancels the question (`released` false); `true` when the button comes up again, so the click never reaches the app underneath. */
  cancel(released: boolean): void;
  /** The first mark drawn or first word spoken of a live turn (for latency measurement). */
  milestone(milestone: Milestone): void;
  /** A button on a notice or on a words-only answer was pressed. */
  action(action: PageAction): void;
}

declare global {
  interface Window {
    talkthrough: TalkthroughApi;
    talkthroughAudio: TalkthroughAudioApi;
    talkthroughSettings: TalkthroughSettingsApi;
  }
}
