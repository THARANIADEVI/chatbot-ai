# Kindred AI Chat

A responsive AI chat web application based on the requirements in `AI Chat Bot.pdf`.

## Run locally

1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env`. Set `GROQ_API_KEY` for live AI replies; set `JWT_SECRET` and `MONGODB_URI` for accounts and cloud history. Generate a JWT secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
4. Start MongoDB, then run `npm run server` in one terminal and `npm run dev` in another.
5. Open the Vite URL shown in the terminal (usually `http://localhost:5173`).

The frontend can be explored without server credentials. Without `VITE_API_URL`, conversations and preferences stay in this browser and chat uses a local demo responder. The server calls Groq through its OpenAI-compatible API; keep `GROQ_API_KEY` on the server and never put it in a `VITE_` variable or frontend code. The default model is `openai/gpt-oss-20b`, with responses capped at 768 completion tokens to limit output length and usage. Adjust `GROQ_MODEL` or `GROQ_MAX_COMPLETION_TOKENS` in `.env` if needed.

## Included

- Responsive chat interface with live loading feedback, conversation search/history, chat categories, and message ratings. Signed-in conversations load from MongoDB and ratings sync to the server.
- Sign up and login with bcrypt password hashing and JWT sessions.
- MongoDB conversation persistence and personal preferences endpoints.
- Groq chat completions, input validation, request rate limits, and Socket.io events.
- Light/dark theme, custom assistant name, and an insights view; role-protected admin analytics API.

Set a user's `role` to `admin` in MongoDB to enable the analytics endpoint. Keep `.env` private and use a strong random JWT secret in production. The app currently uses React + Vite rather than Next.js and plain CSS rather than Tailwind; the PDF allows React.js or its frameworks, and specifies Tailwind as a preferred UI stack.
