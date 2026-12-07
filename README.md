# Cache

**Save anything. Your AI remembers it.**

Cache is a personal memory layer for AI. Save the pages and highlights you come across, and when you later ask ChatGPT for help, Cache finds the relevant things you saved and adds them to your prompt, so you stop copy-pasting and the answers use what you've read.

Website: [cachemind.github.io/Cache-landing](https://cachemind.github.io/Cache-landing/)

> **Status:** pre-launch and in active development.

## How it works

1. **Save:** the Chrome extension saves the current page or a selection, from the popup or a keyboard shortcut.
2. **Process:** the backend fetches and parses the page, summarises it, extracts key points and stores an embedding in Supabase (Postgres + pgvector).
3. **Recall:** as you type in ChatGPT, Cache retrieves your most relevant items, shows them in a small chip, and prepends them to your message when you send it.

Retrieval mixes three signals: semantic similarity (pgvector), keyword search (Postgres full-text search) and tag overlap.

## Repo layout

| Path | What it is |
|---|---|
| `apps/extension/` | Chrome extension (Manifest V3): capture, popup, ChatGPT integration |
| `apps/worker/` | Backend API (Node.js + Express): saving, retrieval, API keys, usage tracking |
| `apps/desktop/` | Desktop companion app (Tauri) |
| `supabase/migrations/` | Database schema, with row-level security on every table |

## Run it locally

You need Node.js 22+, a Supabase project, and either [Ollama](https://ollama.com) (free, local) or an OpenAI API key.

1. Apply the migrations in `supabase/migrations/` to your Supabase project.
2. Copy `.env.example` to `.env` and fill in your Supabase URL and keys and your model settings.
3. Start the backend:

   ```bash
   cd apps/worker
   npm install
   npm run dev
   ```

4. Point the extension at your project: it is set to the hosted Cache project, so change `SUPABASE_URL` and the anon key in `apps/extension/popup/popup.js` and `apps/extension/service_worker.js`.
5. Load the extension: open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose `apps/extension/`.

## License

[AGPL-3.0](LICENSE)
