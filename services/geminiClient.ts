// Calls FinSync's server-side Gemini endpoint (api/gemini.ts).
// The Gemini API key stays on the server; nothing here needs it.

export type GeminiTask =
  | 'stockDetails'
  | 'topMovers'
  | 'heatmap'
  | 'stockAnalysis'
  | 'marketSummary'
  | 'chat';

// Tasks the server lets the CDN cache, so they're sent as GET requests.
const CACHEABLE_TASKS: ReadonlySet<GeminiTask> = new Set(['stockDetails', 'topMovers', 'heatmap']);

export class GeminiRequestError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** Runs one FinSync AI task on the server and returns Gemini's text output. */
export async function runGeminiTask(task: GeminiTask, input: Record<string, unknown> = {}): Promise<string> {
  let response: Response;

  if (CACHEABLE_TASKS.has(task)) {
    const params = new URLSearchParams({ task });
    if (typeof input.symbol === 'string') params.set('symbol', input.symbol);
    response = await fetch(`/api/gemini?${params.toString()}`);
  } else {
    response = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task, input }),
    });
  }

  let body: { text?: string; error?: string } = {};
  try {
    body = await response.json();
  } catch {
    // Non-JSON response, handled below
  }

  if (!response.ok) {
    // Keep "429" in the message: existing callers check for it to show a rate-limit notice.
    const reason = body.error ?? `request failed`;
    throw new GeminiRequestError(`Gemini ${response.status}: ${reason}`, response.status);
  }

  return body.text ?? '';
}
