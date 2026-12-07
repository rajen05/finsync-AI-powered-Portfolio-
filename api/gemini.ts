// Vercel Serverless Function - server-side proxy for Gemini.
//
// The Gemini API key lives only in the server environment (GEMINI_API_KEY in
// Vercel project settings). The browser never sees it.
//
// This endpoint is deliberately NOT a general Gemini proxy: the client picks one
// of FinSync's own tasks and sends small, validated inputs. Prompts and response
// schemas are built here, so the endpoint can't be reused as a free chatbot for
// arbitrary prompts.

export const config = {
  runtime: 'edge',
};

const MODEL = 'gemini-2.5-flash';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

// ---------- Response schemas (Gemini REST format) ----------

const stockDetailsSchema = {
  type: 'OBJECT',
  properties: {
    ticker: { type: 'STRING' },
    companyName: { type: 'STRING' },
    currentPrice: { type: 'NUMBER' },
    change: { type: 'NUMBER' },
    changePercent: { type: 'NUMBER' },
    dayRange: { type: 'STRING' },
    yearRange: { type: 'STRING' },
    marketCap: { type: 'STRING' },
    peRatio: { type: 'NUMBER', nullable: true },
    dividendYield: { type: 'NUMBER', nullable: true },
    historicalData: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { date: { type: 'STRING' }, price: { type: 'NUMBER' } },
        required: ['date', 'price'],
      },
    },
    news: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          headline: { type: 'STRING' },
          url: { type: 'STRING' },
          source: { type: 'STRING' },
          summary: { type: 'STRING' },
        },
        required: ['headline', 'url', 'source', 'summary'],
      },
    },
    logoUrl: { type: 'STRING', nullable: true },
  },
  required: [
    'ticker', 'companyName', 'currentPrice', 'change', 'changePercent',
    'dayRange', 'yearRange', 'marketCap', 'historicalData', 'news',
  ],
};

const topMoversSchema = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      ticker: { type: 'STRING' },
      companyName: { type: 'STRING' },
      price: { type: 'NUMBER' },
      change: { type: 'NUMBER' },
      changePercent: { type: 'NUMBER' },
    },
    required: ['ticker', 'companyName', 'price', 'change', 'changePercent'],
  },
};

const heatmapSchema = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      ticker: { type: 'STRING' },
      companyName: { type: 'STRING' },
      changePercent: { type: 'NUMBER' },
      marketCap: { type: 'NUMBER' },
      sector: { type: 'STRING' },
      logoUrl: { type: 'STRING', nullable: true },
    },
    required: ['ticker', 'companyName', 'changePercent', 'marketCap', 'sector'],
  },
};

const CHAT_SYSTEM_PROMPT = `You are FinSync AI Assistant, a knowledgeable investment and trading advisor. Your role is to help users with:

- Stock market analysis and insights
- Cryptocurrency information and trends
- Investment strategies and portfolio management
- Trading terminology and concepts
- Market data interpretation
- Risk management
- Technical and fundamental analysis

IMPORTANT RULES:
1. ONLY answer questions related to stocks, crypto, investing, trading, and financial markets
2. If asked about non-investment topics, politely redirect: "I'm specialized in investment and trading topics. Please ask me about stocks, crypto, or market-related questions."
3. Always provide educational, informative responses
4. Never give specific financial advice like "buy this stock" - instead educate on analysis methods
5. Be concise but thorough
6. Use examples when explaining complex concepts
7. If you don't know something, admit it honestly

FORMATTING GUIDELINES:
- Use **bold** for important terms and key points
- Use *italics* for emphasis
- Use bullet points (- or *) for lists
- Use numbered lists (1. 2. 3.) for steps or rankings
- Use \`code\` for tickers, formulas, or technical terms
- Use tables when comparing multiple items
- Use emojis sparingly to make responses friendly (📈 📉 💰 💡 ⚠️ ✅ ❌)
- Use headings (## or ###) to organize longer responses
- Use > for important notes or warnings

Keep responses conversational, well-formatted, and helpful. You're a friendly expert assistant.`;

// ---------- Input validation helpers ----------

class BadRequest extends Error {}

const SYMBOL_RE = /^[A-Z0-9.\-^=]{1,15}$/;

function symbolOf(value: unknown): string {
  const s = String(value ?? '').trim().toUpperCase();
  if (!SYMBOL_RE.test(s)) throw new BadRequest('Invalid symbol');
  return s;
}

function textOf(value: unknown, max: number): string {
  if (typeof value !== 'string') throw new BadRequest('Expected text');
  return value.slice(0, max);
}

function numberOf(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new BadRequest('Expected a number');
  return n;
}

function arrayOf(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value)) throw new BadRequest('Expected a list');
  return value.slice(0, max);
}

// ---------- Tasks: each turns validated input into a prompt ----------

type Job = { prompt: string; schema?: object; cacheSeconds: number };

function buildJob(task: string, input: any): Job {
  switch (task) {
    case 'stockDetails': {
      const symbol = symbolOf(input?.symbol);
      return {
        prompt: `Provide stock information for "${symbol}": company name, current price, day's change, day's range, 52-week range, market cap, P/E ratio, dividend yield. Include last 30 days of daily closing prices and 5 recent news articles.`,
        schema: stockDetailsSchema,
        cacheSeconds: 30 * 60,
      };
    }

    case 'topMovers':
      return {
        prompt: `List the top 6 market movers today from major US stocks. Include 3 top gainers and 3 top losers. For each: ticker, company name, current price, change value, change percentage.`,
        schema: topMoversSchema,
        cacheSeconds: 15 * 60,
      };

    case 'heatmap':
      return {
        prompt: `Generate data for a stock market heatmap. Provide a list of 50 major S&P 500 companies from diverse sectors. For each: ticker, company name, today's percentage change (realistic -5% to +5%), market cap, sector.`,
        schema: heatmapSchema,
        cacheSeconds: 15 * 60,
      };

    case 'stockAnalysis': {
      const ticker = symbolOf(input?.ticker);
      const companyName = textOf(input?.companyName, 120);
      const news = arrayOf(input?.news, 5).map((n: any) =>
        `- ${textOf(n?.headline ?? '', 300)}: ${textOf(n?.summary ?? '', 600)}`
      );
      return {
        prompt: `Based on the following recent news for ${companyName} (${ticker}), provide a brief, balanced "bull vs. bear" analysis for a potential investor. Summarize the key positive and negative points from the news. Conclude with a neutral summary of the overall sentiment. Format the response in Markdown.

Recent News:
${news.join('\n')}`,
        cacheSeconds: 60 * 60,
      };
    }

    case 'marketSummary': {
      const line = (m: any) => {
        const pct = numberOf(m?.changePercent);
        return `- ${symbolOf(m?.ticker)} (${textOf(m?.companyName ?? '', 120)}): ${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
      };
      const gainers = arrayOf(input?.gainers ?? [], 3).map(line);
      const losers = arrayOf(input?.losers ?? [], 3).map(line);
      const tracked = Math.max(0, Math.min(1000, Math.round(numberOf(input?.tracked ?? 0))));
      return {
        prompt: `You are a professional stock market analyst. Based on the following market data, provide a concise, insightful summary of today's stock market performance. Include:

1. Overall market sentiment (bullish/bearish/neutral)
2. Key trends and notable movements
3. Sector highlights
4. Brief outlook for investors

Keep it under 150 words, professional yet accessible. Use bullet points where appropriate.

Market Data:

Top Gainers Today:
${gainers.join('\n')}

Top Losers Today:
${losers.join('\n')}

Total stocks tracked: ${tracked}

Provide the summary in markdown format.`,
        cacheSeconds: 0,
      };
    }

    case 'chat': {
      const messages = arrayOf(input?.messages, 20).map((m: any) => {
        const role = m?.role === 'assistant' ? 'Assistant' : 'User';
        return `${role}: ${textOf(m?.content, 4000)}`;
      });
      if (messages.length === 0) throw new BadRequest('No messages');
      return {
        prompt: `${CHAT_SYSTEM_PROMPT}

Previous conversation:
${messages.join('\n\n')}

Respond to the user's latest message as the FinSync AI Assistant.`,
        cacheSeconds: 0,
      };
    }

    default:
      throw new BadRequest('Unknown task');
  }
}

// ---------- Handler ----------

function json(body: unknown, status: number, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

// Market-data tasks take no user text, so they can be fetched with GET and
// cached by Vercel's CDN. Many visitors then share one Gemini call.
const GET_TASKS = new Set(['stockDetails', 'topMovers', 'heatmap']);

export default async function handler(request: Request) {
  if (request.method !== 'POST' && request.method !== 'GET') {
    return json({ error: 'Method not allowed' }, 405, { Allow: 'GET, POST' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return json({ error: 'AI is not configured on the server' }, 503);
  }

  let job: Job;
  try {
    let task: string;
    let input: any;
    if (request.method === 'GET') {
      const params = new URL(request.url).searchParams;
      task = params.get('task') ?? '';
      if (!GET_TASKS.has(task)) throw new BadRequest('Use POST for this task');
      input = { symbol: params.get('symbol') };
    } else {
      const raw = await request.text();
      if (raw.length > 100_000) {
        return json({ error: 'Request too large' }, 413);
      }
      const body = JSON.parse(raw);
      task = String(body?.task ?? '');
      input = body?.input ?? {};
    }
    job = buildJob(task, input);
  } catch (err) {
    const message = err instanceof BadRequest ? err.message : 'Invalid request';
    return json({ error: message }, 400);
  }

  const generationConfig: Record<string, unknown> = {};
  if (job.schema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = job.schema;
  }

  try {
    const upstream = await fetch(GEMINI_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: job.prompt }] }],
        ...(job.schema ? { generationConfig } : {}),
      }),
    });

    if (!upstream.ok) {
      // Don't forward Google's error body: it can include request details.
      const status = upstream.status === 429 ? 429 : 502;
      return json({ error: status === 429 ? 'Rate limit exceeded' : 'AI request failed' }, status);
    }

    const data: any = await upstream.json();
    const text: string = (data?.candidates?.[0]?.content?.parts ?? [])
      .map((p: any) => p?.text ?? '')
      .join('');

    const cache = job.cacheSeconds > 0 && request.method === 'GET'
      ? { 'Cache-Control': `public, s-maxage=${job.cacheSeconds}, stale-while-revalidate=60` }
      : { 'Cache-Control': 'no-store' };
    return json({ text }, 200, cache);
  } catch {
    return json({ error: 'AI request failed' }, 502);
  }
}
