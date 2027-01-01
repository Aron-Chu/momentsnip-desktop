import instructions from './promptInstructions.txt?raw';

/** Optional, installed models only. Never send footage, filenames or the transcript. */
type Session = {
  prompt(input: string, options: { signal: AbortSignal; responseConstraint: object }): Promise<string>;
  destroy(): void;
};
type LanguageOptions = {
  expectedInputs: { type: 'text'; languages: string[] }[];
  expectedOutputs: { type: 'text'; languages: string[] }[];
};
type LocalModel = {
  availability(options: LanguageOptions): Promise<string>;
  create(options: LanguageOptions & {
    signal: AbortSignal;
    initialPrompts: { role: 'system'; content: string }[];
  }): Promise<Session>;
};

const languages: LanguageOptions = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};


export type Provider = 'browser' | 'desktop';
type Bridge = { __TAURI__?: { core: { invoke<T>(command: string, args?: { text: string }): Promise<T> } } };

function bridge() {
  if (import.meta.env.MODE !== 'desktop') return;
  return (window as unknown as Bridge).__TAURI__?.core;
}

function browserModel(): LocalModel | undefined {
  if (import.meta.env.MODE === 'showcase') return;
  return (globalThis as typeof globalThis & { LanguageModel?: LocalModel }).LanguageModel;
}

export async function availableProvider(): Promise<Provider | null> {
  // Never call create() for a model that still needs a download.
  try {
    if (await browserModel()?.availability(languages) === 'available') return 'browser';
  } catch { /* WebView can expose the interface without a usable model. */ }
  try {
    if (await bridge()?.invoke<boolean>('local_edit_available') === true) return 'desktop';
  } catch { /* Older Desktop builds support commands only. */ }
  return null;
}

async function browserReply(text: string, signal: AbortSignal): Promise<string> {
  const model = browserModel();
  if (!model || await model.availability(languages) !== 'available') throw new Error('Browser model unavailable');
  signal.throwIfAborted();
  const session = await model.create({ ...languages, signal, initialPrompts: [{ role: 'system', content: instructions }] });
  try {
    const raw = await session.prompt(text, {
      signal,
      responseConstraint: {
        type: 'object',
        properties: { commands: { type: 'string' } },
        required: ['commands'],
        additionalProperties: false,
      },
    });
    signal.throwIfAborted();
    return raw;
  } finally {
    session.destroy();
  }
}

export async function translateRequest(provider: Provider, text: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!text.trim() || text.length > 400) throw new Error('Invalid request');
  const raw = provider === 'browser'
    ? await browserReply(text, signal)
    : await bridge()?.invoke<string>('local_edit_plan', { text });
  signal.throwIfAborted();
  if (typeof raw !== 'string' || raw.length > 1024) throw new Error('Invalid reply');
  const data = JSON.parse(raw);
  if (!data || Object.keys(data).length !== 1 || typeof data.commands !== 'string') throw new Error('Invalid reply');
  return data.commands;
}
