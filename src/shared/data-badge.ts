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

const HEARING: Record<string, string> = {
  'local-speech-server': 'speech server',
  'whisper-cpp': 'local whisper (this PC)',
  'windows-speech': 'Windows speech (this PC)',
};

export function dataBadge(input: DataBadgeInput): DataBadge {
  const routes: Route[] = [input.model];
  if (input.laterRoute && input.laterRoute !== input.model) routes.push(input.laterRoute);
  const providers = [...new Set(routes.map((r) => PROVIDERS[r]).filter((p): p is string => p !== null))];
  const question = providers.length === 0 ? 'stays on this PC' : providers.join(' and ');
  // the first engine hears the recording; the others only take over when it fails
  const first = input.hearing[0];
  const recording = first === undefined ? null : HEARING[first] ?? 'speech server';
  const voice = input.voice === 'server' ? 'voice server' : input.voice === 'system' ? 'system voice (this PC)' : null;
  const parts = [`Screen & question: ${question}`, ...(recording ? [`Recording: ${recording}`] : []), ...(voice ? [`Voice: ${voice}`] : [])];
  return { question, recording, voice, line: parts.join(' · ') };
}
