// LLM provider abstraction — summarize + embed + rerank via Ollama or OpenAI
import { getModel, buildUsageRecord } from './pricing.js';

const DENSE_EXTRACT_PROMPT = `You are extracting the core substance from content a user saved. Your extraction will be injected into AI conversations as context.

Rules:
1. Extract SPECIFIC arguments, claims, data points, and frameworks — not a book report.
2. Lead with the author's core thesis in one sentence.
3. Include specific numbers, names, percentages, and examples the author uses.
4. Capture non-obvious or contrarian claims — the reason someone would save this.
5. NEVER write "this article discusses" or "the author talks about" — state the claims directly.
6. Write as dense knowledge. Every sentence must contain a fact that cannot be generated from the title alone.
7. After the dense summary, list 3-5 key points as bullet lines starting with "- ".
8. After key points, list 3-7 lowercase topic tags that precisely describe the DOMAIN of this content.
9. Return in this exact format:
SUMMARY: <dense 100-150 word extraction>
KEY_POINTS:
- <point 1>
- <point 2>
- <point 3>
TAGS: <comma-separated lowercase tags>`;

const RERANK_PROMPT = `You are a strict relevance judge. Given a user's query and a list of saved items, determine which items are DIRECTLY relevant.

An item is relevant ONLY if it specifically addresses the topic of the query. General or tangential matches are NOT relevant.

Query: "{query}"

Items:
{items}

Return ONLY the numbers of directly relevant items as a comma-separated list.
If NO items are directly relevant, return exactly the word "none".
Answer:`;

function parseDenseResponse(text) {
  const summaryMatch = text.match(/SUMMARY:\s*([\s\S]*?)(?=KEY_POINTS:|TAGS:|$)/i);
  const keyPointsMatch = text.match(/KEY_POINTS:\s*([\s\S]*?)(?=TAGS:|$)/i);
  const tagsMatch = text.match(/TAGS:\s*(.*)/i);

  let summary = summaryMatch ? summaryMatch[1].trim() : text.trim();
  let key_points = [];
  let tags = [];

  if (keyPointsMatch) {
    key_points = keyPointsMatch[1]
      .split('\n')
      .map(line => line.replace(/^[-•*]\s*/, '').trim())
      .filter(line => line.length > 5);
  }

  if (tagsMatch) {
    tags = tagsMatch[1]
      .split(',')
      .map(t => t.trim().toLowerCase().replace(/[^a-z0-9\s-]/g, ''))
      .filter(t => t.length > 1 && t.length < 30);
  }

  // Fallback: if no structured format, use the whole text as summary
  if (!summary || summary.length < 20) {
    summary = text.trim();
  }

  return { summary, key_points, tags };
}

// ─── Ollama ──────────────────────────────────────────────

export function createOllamaProvider(host, chatModel, embedModel) {
  async function generate(prompt, maxTokens = 500) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5 * 60 * 1000);

    try {
      const res = await fetch(`${host}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: chatModel,
          prompt,
          stream: false,
          options: { temperature: 0.1, num_predict: maxTokens },
        }),
        signal: controller.signal,
      });

      if (!res.ok) throw new Error(`Ollama generate failed: ${res.status}`);
      const data = await res.json();
      return data.response?.trim() || "";
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    async summarize(text, title) {
      const prompt = `${DENSE_EXTRACT_PROMPT}\n\nTitle: ${title || "(untitled)"}\n\nContent:\n${text.slice(0, 3000)}`;
      const raw = await generate(prompt, 500);
      return parseDenseResponse(raw);
    },

    async embed(text) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2 * 60 * 1000);

      try {
        const res = await fetch(`${host}/api/embeddings`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: embedModel, prompt: text.slice(0, 8000) }),
          signal: controller.signal,
        });

        if (!res.ok) throw new Error(`Ollama embed failed: ${res.status}`);
        const data = await res.json();
        return data.embedding;
      } finally {
        clearTimeout(timeout);
      }
    },

    async rerank(query, candidates) {
      const itemsList = candidates.map((c, i) => `${i + 1}. "${c.title}" — ${c.summary?.slice(0, 150)}`).join('\n');
      const prompt = RERANK_PROMPT.replace('{query}', query).replace('{items}', itemsList);
      const raw = await generate(prompt, 50);

      if (raw.toLowerCase().includes('none')) return [];

      const numbers = raw.match(/\d+/g);
      if (!numbers) return [];

      return numbers
        .map(n => parseInt(n) - 1)
        .filter(i => i >= 0 && i < candidates.length)
        .map(i => candidates[i]);
    },
  };
}

// ─── OpenAI ──────────────────────────────────────────────

export function createOpenAIProvider(apiKey) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };

  async function chat(systemPrompt, userContent, operation, maxTokens = 500) {
    const model = getModel(operation);
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI chat failed: ${res.status}`);
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content?.trim() || "";
    const usage = buildUsageRecord(operation, model, data.usage);
    return { content, usage };
  }

  return {
    async summarize(text, title) {
      const { content: raw, usage } = await chat(
        DENSE_EXTRACT_PROMPT,
        `Title: ${title || "(untitled)"}\n\nContent:\n${text.slice(0, 12000)}`,
        'summarize',
        500
      );
      return { ...parseDenseResponse(raw), usage };
    },

    async embed(text) {
      const model = getModel('embed');
      const res = await fetch("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          dimensions: 768,
          input: text.slice(0, 8000),
        }),
      });
      if (!res.ok) throw new Error(`OpenAI embed failed: ${res.status}`);
      const data = await res.json();
      const embedding = data.data?.[0]?.embedding;
      const usage = buildUsageRecord('embed', model, data.usage);
      return { embedding, usage };
    },

    async rerank(query, candidates) {
      const itemsList = candidates.map((c, i) => `${i + 1}. "${c.title}" — ${c.summary?.slice(0, 150)}`).join('\n');
      const prompt = RERANK_PROMPT.replace('{query}', query).replace('{items}', itemsList);
      const { content: raw, usage } = await chat("You are a relevance judge.", prompt, 'rerank', 50);

      if (raw.toLowerCase().includes('none')) return { items: [], usage };

      const numbers = raw.match(/\d+/g);
      if (!numbers) return { items: [], usage };

      const items = numbers
        .map(n => parseInt(n) - 1)
        .filter(i => i >= 0 && i < candidates.length)
        .map(i => candidates[i]);
      return { items, usage };
    },
  };
}

// ─── Factory ─────────────────────────────────────────────

import { spawn, execFileSync } from 'child_process';

// ─── Auto-detection ──────────────────────────────────────

let _copilotChecked = false;
let _copilotAvailable = false;

function isCopilotAvailable() {
  if (_copilotChecked) return _copilotAvailable;
  _copilotChecked = true;
  try {
    execFileSync('copilot', ['--version'], { stdio: 'pipe', timeout: 5000 });
    _copilotAvailable = true;
  } catch { _copilotAvailable = false; }
  return _copilotAvailable;
}

let _detectedProvider = null;
let _detectedLabel = '';

async function detectProvider(env) {
  // User explicitly set a provider → respect it
  if (env.LLM_PROVIDER && env.LLM_PROVIDER !== 'auto') {
    _detectedLabel = `${env.LLM_PROVIDER} (manual)`;
    return env.LLM_PROVIDER;
  }

  // Cached
  if (_detectedProvider) return _detectedProvider;

  // 1. API key → OpenAI (explicit user choice, always fastest)
  if (env.OPENAI_API_KEY) {
    _detectedProvider = 'openai';
    _detectedLabel = 'openai (api key detected)';
    console.log('[llm] Auto-detected: OpenAI API key → using OpenAI');
    return _detectedProvider;
  }

  // 2. Copilot CLI on PATH → use it (fast, free, most devs have it)
  if (isCopilotAvailable()) {
    _detectedProvider = 'copilot';
    _detectedLabel = 'copilot cli (auto-detected)';
    console.log('[llm] Auto-detected: Copilot CLI on PATH → using Copilot');
    return _detectedProvider;
  }

  // 3. Ollama running → use it (local, free)
  const ollamaHost = env.OLLAMA_HOST || 'http://localhost:11434';
  try {
    const res = await fetch(`${ollamaHost}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      _detectedProvider = 'ollama';
      _detectedLabel = 'ollama (auto-detected)';
      console.log('[llm] Auto-detected: Ollama running → using Ollama');
      return _detectedProvider;
    }
  } catch {}

  // 4. Nothing
  console.warn('[llm] ⚠ No LLM provider found. Install Copilot CLI, Ollama, or set OPENAI_API_KEY.');
  _detectedProvider = 'none';
  _detectedLabel = 'none (install copilot cli or ollama)';
  return _detectedProvider;
}

// ─── Copilot CLI ─────────────────────────────────────────
// Spawns `copilot -p <prompt> --output-format json` like Open Design does.
// No tokens — Copilot handles its own auth. Uses GitHub's cloud models (fast).

function copilotGenerate(prompt) {
  return new Promise((resolve, reject) => {
    const copilotBin = process.env.COPILOT_BIN || 'copilot';
    const args = ['-p', prompt, '--output-format', 'json'];

    const child = spawn(copilotBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 120000,
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    child.on('close', (code) => {
      if (code !== 0 && !stdout) {
        reject(new Error(`Copilot CLI exited ${code}: ${stderr.slice(0, 200)}`));
        return;
      }

      // Parse the copilot-stream-json format
      // The actual content is in events with type "assistant.message"
      let text = '';
      try {
        const lines = stdout.split('\n').filter(l => l.trim());
        for (const line of lines) {
          try {
            const event = JSON.parse(line);
            // copilot-stream-json: final message has type "assistant.message" with data.content
            if (event.type === 'assistant.message' && event.data?.content) {
              text = event.data.content;
            }
          } catch (e) {
            // Not JSON — skip
            text += line;
          }
        }
      } catch (e) {
        // If JSON parsing fails entirely, use raw stdout
        text = stdout;
      }

      // Fallback: if no structured content found, use raw stdout
      if (!text.trim()) text = stdout;

      // Strip any markdown code fences the model might add
      text = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();

      resolve(text);
    });

    child.on('error', (err) => {
      reject(new Error(`Failed to spawn copilot: ${err.message}`));
    });
  });
}

export function createCopilotProvider(embedProvider) {
  return {
    async summarize(text, title) {
      const prompt = `${DENSE_EXTRACT_PROMPT}\n\nTitle: ${title || "(untitled)"}\n\nContent:\n${text.slice(0, 6000)}`;
      const raw = await copilotGenerate(prompt);
      return parseDenseResponse(raw);
    },

    // Copilot CLI doesn't do embeddings — delegate to Ollama
    embed: embedProvider.embed.bind(embedProvider),

    async rerank(query, candidates) {
      const itemsList = candidates.map((c, i) => `${i + 1}. "${c.title}" — ${c.summary?.slice(0, 150)}`).join('\n');
      const prompt = RERANK_PROMPT.replace('{query}', query).replace('{items}', itemsList);
      const raw = await copilotGenerate(prompt);

      if (raw.toLowerCase().includes('none')) return [];
      const numbers = raw.match(/\d+/g);
      if (!numbers) return [];
      return numbers
        .map(n => parseInt(n) - 1)
        .filter(i => i >= 0 && i < candidates.length)
        .map(i => candidates[i]);
    },
  };
}

export async function createProvider(env) {
  const provider = await detectProvider(env);

  const ollamaHost = env.OLLAMA_HOST || "http://localhost:11434";
  const chatModel = env.OLLAMA_CHAT_MODEL || "gemma3:1b";
  const embedModel = env.OLLAMA_EMBED_MODEL || "nomic-embed-text";

  const ollama = createOllamaProvider(ollamaHost, chatModel, embedModel);
  const openai = env.OPENAI_API_KEY ? createOpenAIProvider(env.OPENAI_API_KEY) : null;

  let llm;
  if (provider === 'copilot') llm = createCopilotProvider(ollama);
  else if (provider === 'openai' && openai) llm = openai;
  else llm = ollama;

  // Embeddings: Copilot CLI can't embed, so always Ollama unless OpenAI key
  const embedder = env.EMBED_PROVIDER === 'openai' && openai ? openai : ollama;

  return { llm, embedder, provider: _detectedLabel };
}
