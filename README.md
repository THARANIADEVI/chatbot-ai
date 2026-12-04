# Kindred AI Chat

A responsive AI chat web application based on the requirements in `AI Chat Bot.pdf`.

## Run locally

1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Run the latest [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL Editor. Re-run it when updating an existing project; it now provisions the private attachment table, storage bucket, and owner-only RLS policies. Copy `.env.example` to `.env` and set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `GROQ_API_KEY`. `SUPABASE_SECRET_KEY` is optional and only used for admin analytics. Add the Vercel URL to Supabase Auth → URL Configuration → Redirect URLs so email confirmation can return to the app.
4. Run `npm run server` in one terminal and `npm run dev` in another.
5. Open the Vite URL shown in the terminal (usually `http://localhost:5173`).

The app opens on a sign-in/create-account screen and requires `VITE_API_URL` plus Supabase Auth to enter chat. Supabase Auth handles accounts, and the backend forwards each user's access token to Postgres so the included RLS policies enforce ownership. The server calls Groq through its OpenAI-compatible API; keep `GROQ_API_KEY` and (if used) `SUPABASE_SECRET_KEY` on the server, never in a `VITE_` variable or frontend code. Set `CLIENT_ORIGIN` to your local frontend origin; the deployed Vercel origin is also allowed by default and can be overridden with `VERCEL_ORIGIN`. The default model is `openai/gpt-oss-20b`, with responses capped at 768 completion tokens to limit output length and usage. Adjust `GROQ_MODEL` or `GROQ_MAX_COMPLETION_TOKENS` in `.env` if needed.

## Included

- Responsive chat interface with live loading feedback, conversation search/history, chat categories, and message ratings. Signed-in conversations load from Supabase and ratings sync to the server.
- Sign up and login through Supabase Auth sessions.
- Supabase Auth, Postgres conversation persistence, and personal preferences with row-level security. SQL schema and policies are in `supabase/schema.sql`.
- Groq chat completions, input validation, request rate limits, user-scoped five-minute response caching, and authenticated Socket.io rooms limited to each user conversations.
- Private conversation attachments for PDF, TXT, Markdown, CSV, and JSON files (up to four files, 10 MB each). PDFs and text files are extracted for assistant context; files are stored in a private Supabase Storage bucket with per-user RLS and short-lived download links.
- Formatted assistant Markdown with readable headings, lists, code, and tables; quick-start cards focus the composer without sending a canned prompt.
- Light/dark theme, custom assistant name, and an insights view; role-protected admin analytics for usage, feedback, and average AI response time.

To enable admin analytics, update that user's `profiles.role` to `admin` in the Supabase SQL Editor and set `SUPABASE_SECRET_KEY` on the server. Keep `.env` private. If Supabase email confirmation is enabled, users must confirm their email before logging in. The app currently uses React + Vite rather than Next.js and plain CSS rather than Tailwind; the PDF allows React.js or its frameworks, and specifies Tailwind as a preferred UI stack.
