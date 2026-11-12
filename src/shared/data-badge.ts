// A short line that says where a question's data goes: the screenshot and the question (to a model, on this PC or at a provider), the recording of the
// voice (to a recogniser) and the spoken answer (to a voice). Pure: it only words what main knows about the running setup, and collects no data of its own.

import type { Route } from './settings-form.ts';

/** How the spoken answer is made: by a voice server, by the system voice, or not at all (text captions only). */
export type VoiceKind = 'server' | 'system' | 'none';

export type DataBadgeInput = {
  /** The route that writes the first step, and the one that writes the later steps when it is another. */
  model: Route;
  laterRoute?: Route | '' | undefined;
  /** The engines that hear the recording, in the order they are tried (the ids the speech service reports). */
  hearing: readonly string[];
  voice: VoiceKind;
  /** The route that writes the richer version when it is asked for: it gets the screenshot and the question too. */
  detailRoute?: Route | '' | undefined;
  /** The address of a backend that is handed the question and the screenshot (a remote one is named; one on this PC is not). */
  backendUrl?: string | undefined;
  /** The address the OpenAI route is sent to when it is not OpenAI's own. */
  openaiBaseUrl?: string | undefined;
};

export type DataBadge = {
  /** Where the screenshot and the question go. */
  question: string;
  /** What hears the recording; null when nothing can. */
  recording: string | null;
  /** What speaks the answer; null when nothing is spoken. */
  voice: string | null;
  /** The three in one line. */
  line: string;
};

/** The provider each route sends the screenshot and the question to; the local route sends them nowhere. */
const PROVIDERS: Record<Route, string | null> = { local: null, claude: 'Claude', codex: 'Codex', openai: 'OpenAI' };

/** The host of an address, or undefined when it does not parse. */
export function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host || undefined;
  } catch {
    return undefined;
  }
}

/** Whether a host is this PC. */
function isThisPc(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

/** The OpenAI route's name: OpenAI only when it goes to OpenAI's own host, otherwise the host that really gets the data. */
function providerName(route: Route, openaiHost: string | undefined): string | null {
  if (route === 'openai' && openaiHost !== undefined && openaiHost !== 'api.openai.com') return `OpenAI-compatible (${openaiHost})`;
  return PROVIDERS[route];
}

const HEARING: Record<string, string> = {
  'local-speech-server': 'speech server',
  'whisper-cpp': 'local whisper (this PC)',
  'windows-speech': 'Windows speech (this PC)',
};

export function dataBadge(input: DataBadgeInput): DataBadge {
  const routes: Route[] = [input.model];
  if (input.laterRoute && input.laterRoute !== input.model) routes.push(input.laterRoute);
  const openaiHost = hostOf(input.openaiBaseUrl);
  const providers = [...new Set(routes.map((r) => providerName(r, openaiHost)).filter((p): p is string => p !== null))];
  // The richer version and a backend get the same screenshot and question when they are used, so they are named too (a provider already named is not said twice).
  const detail = input.detailRoute ? providerName(input.detailRoute, openaiHost) : null;
  const backendHost = hostOf(input.backendUrl);
  const extras = [
    ...(detail !== null && !providers.includes(detail) ? [`detail: ${detail}`] : []),
    ...(backendHost !== undefined && !isThisPc(backendHost) ? [`handoff: ${backendHost}`] : []),
  ];
  // A local answer that can still go elsewhere says only that the answer is local: never that the question stays here.
  const head = providers.length === 0 ? (extras.length === 0 ? 'stays on this PC' : 'answer on this PC') : providers.join(' and ');
  const question = [head, ...extras].join(', ');
  // the first engine hears the recording; the others only take over when it fails
  const first = input.hearing[0];
  const recording = first === undefined ? null : HEARING[first] ?? 'speech server';
  const voice = input.voice === 'server' ? 'voice server' : input.voice === 'system' ? 'system voice (this PC)' : null;
  const parts = [`Screen & question: ${question}`, ...(recording ? [`Recording: ${recording}`] : []), ...(voice ? [`Voice: ${voice}`] : [])];
  return { question, recording, voice, line: parts.join(' · ') };
}
