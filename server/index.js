require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const OpenAI = require('openai');
const { createClient } = require('@supabase/supabase-js');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const clientOrigins = [...new Set([
  ...(process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(origin => origin.trim()).filter(Boolean),
  process.env.VERCEL_ORIGIN || 'https://chatbot-ai-bice-kappa.vercel.app',
])];
const corsOptions = { origin: clientOrigins };
const io = new Server(server, { cors: corsOptions });
app.use(cors(corsOptions));
app.use(express.json({ limit: '32kb' }));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabaseReady = Boolean(supabaseUrl && supabaseKey);
const authClient = supabaseReady
  ? createClient(supabaseUrl, supabaseKey, { auth: { autoRefreshToken: false, persistSession: false } })
  : null;
const adminClient = supabaseReady && process.env.SUPABASE_SECRET_KEY
  ? createClient(supabaseUrl, process.env.SUPABASE_SECRET_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
  : null;

function userClient(token) {
  return createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

const rateLimit = (max = 35, windowMs = 60000) => {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const recent = (hits.get(req.ip) || []).filter(time => now - time < windowMs);
    if (recent.length >= max) return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
    recent.push(now);
    hits.set(req.ip, recent);
    next();
  };
};

async function readUser(req) {
  if (!supabaseReady) throw new Error('Supabase is not configured');
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data.user) return null;
  req.accessToken = token;
  req.db = userClient(token);
  req.user = data.user;
  return data.user;
}

const auth = async (req, res, next) => {
  try {
    if (!await readUser(req)) return res.status(401).json({ error: 'Please sign in' });
    next();
  } catch (error) {
    res.status(503).json({ error: error.message });
  }
};

function publicUser(user) {
  return { id: user.id, name: user.user_metadata?.name || user.email?.split('@')[0] || 'User', email: user.email, role: 'user' };
}

function issueSession(res, data, status = 200) {
  if (!data.session) {
    return res.status(status).json({ confirmationRequired: true, user: data.user ? publicUser(data.user) : null });
  }
  return res.status(status).json({ token: data.session.access_token, refreshToken: data.session.refresh_token, user: publicUser(data.user) });
}

app.get('/api/health', (_req, res) => res.json({
  ok: true,
  aiConfigured: Boolean(process.env.GROQ_API_KEY),
  databaseConfigured: supabaseReady,
}));

app.post('/api/auth/signup', rateLimit(10), async (req, res) => {
  if (!supabaseReady) return res.status(503).json({ error: 'Supabase is not configured.' });
  const { name, email, password } = req.body;
  if (!name?.trim() || !/^\S+@\S+\.\S+$/.test(email || '') || typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Enter a name, valid email and password of at least six characters' });
  }
  const { data, error } = await authClient.auth.signUp({
    email: email.trim().toLowerCase(), password,
    options: {
      data: { name: name.trim().slice(0, 60) },
      emailRedirectTo: process.env.AUTH_REDIRECT_URL || process.env.VERCEL_ORIGIN || 'https://chatbot-ai-bice-kappa.vercel.app',
    },
  });
  if (error) return res.status(400).json({ error: error.message });
  return issueSession(res, data, 201);
});

app.post('/api/auth/login', rateLimit(10), async (req, res) => {
  if (!supabaseReady) return res.status(503).json({ error: 'Supabase is not configured.' });
  const { email, password } = req.body;
  const { data, error } = await authClient.auth.signInWithPassword({ email: String(email || '').trim().toLowerCase(), password: password || '' });
  if (error) return res.status(401).json({ error: 'Email or password is incorrect' });
  return issueSession(res, data);
});

app.post('/api/auth/refresh', rateLimit(30), async (req, res) => {
  if (!supabaseReady) return res.status(503).json({ error: 'Supabase is not configured.' });
  const refreshToken = String(req.body.refreshToken || '');
  if (!refreshToken) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  const { data, error } = await authClient.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data.session) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  return issueSession(res, data);
});

app.get('/api/auth/me', auth, async (req, res) => {
  const { data: profile } = await req.db.from('profiles').select('role').eq('id', req.user.id).maybeSingle();
  res.json({ user: { ...publicUser(req.user), role: profile?.role || 'user' } });
});

function conversationSelect(db) {
  return db.from('conversations').select('id, client_id, title, category, updated_at, messages(id, role, content, rating, created_at)');
}

function formatConversation(row) {
  return {
    id: row.client_id,
    clientId: row.client_id,
    title: row.title,
    category: row.category,
    updatedAt: row.updated_at,
    messages: (row.messages || []).sort((a, b) => new Date(a.created_at) - new Date(b.created_at)).map(message => ({
      _id: message.id, role: message.role, content: message.content,
      rating: message.rating, createdAt: message.created_at,
    })),
  };
}

app.get('/api/conversations', auth, async (req, res) => {
  const { data, error } = await conversationSelect(req.db).order('updated_at', { ascending: false });
  if (error) return res.status(500).json({ error: 'Could not load conversations' });
  res.json((data || []).map(formatConversation));
});

app.get('/api/conversations/:id', auth, async (req, res) => {
  const { data, error } = await conversationSelect(req.db).eq('client_id', req.params.id).maybeSingle();
  if (error || !data) return res.status(404).json({ error: 'Conversation not found' });
  res.json(formatConversation(data));
});

app.delete('/api/conversations/:id', auth, async (req, res) => {
  const { error } = await req.db.from('conversations').delete().eq('client_id', req.params.id);
  if (error) return res.status(500).json({ error: 'Could not delete conversation' });
  res.json({ ok: true });
});

app.patch('/api/conversations/:id/messages/:messageId/rating', auth, async (req, res) => {
  const { rating } = req.body;
  if (![-1, 1].includes(rating)) return res.status(400).json({ error: 'Rating must be 1 or -1' });
  const { data: conversation } = await req.db.from('conversations').select('id').eq('client_id', req.params.id).maybeSingle();
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const { data, error } = await req.db.from('messages').update({ rating })
    .eq('id', req.params.messageId).eq('conversation_id', conversation.id).select('id').maybeSingle();
  if (error || !data) return res.status(404).json({ error: 'Message not found' });
  res.json({ ok: true });
});

app.get('/api/preferences', auth, async (req, res) => {
  const { data, error } = await req.db.from('profiles').select('bot_name, theme').eq('id', req.user.id).single();
  if (error) return res.status(500).json({ error: 'Could not load preferences' });
  res.json({ botName: data.bot_name, theme: data.theme });
});

app.patch('/api/preferences', auth, async (req, res) => {
  const patch = {};
  if (req.body.botName !== undefined) patch.bot_name = String(req.body.botName).trim().slice(0, 24) || 'Kindred';
  if (['light', 'dark'].includes(req.body.theme)) patch.theme = req.body.theme;
  const { data, error } = await req.db.from('profiles').update(patch).eq('id', req.user.id).select('bot_name, theme').single();
  if (error) return res.status(500).json({ error: 'Could not save preferences' });
  res.json({ botName: data.bot_name, theme: data.theme });
});

app.post('/api/chat', rateLimit(30), auth, async (req, res) => {
  try {
    const message = String(req.body.message || '').trim();
    if (!message || message.length > 4000) return res.status(400).json({ error: 'Message must be between 1 and 4000 characters' });
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ error: 'AI is not configured. Add GROQ_API_KEY to the server environment.' });

    let botName = 'Kindred';
    if (req.user) {
      const { data } = await req.db.from('profiles').select('bot_name').eq('id', req.user.id).maybeSingle();
      if (data?.bot_name) botName = data.bot_name;
    }
    const groq = new OpenAI({ apiKey: process.env.GROQ_API_KEY, baseURL: 'https://api.groq.com/openai/v1', timeout: 45000 });
    const history = Array.isArray(req.body.history)
      ? req.body.history.slice(-8).filter(m => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string')
        .map(m => ({ role: m.role, content: m.content.slice(0, 2000) }))
      : [];
    const result = await groq.chat.completions.create({
      model: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
      max_completion_tokens: Number(process.env.GROQ_MAX_COMPLETION_TOKENS) || 768,
      messages: [
        { role: 'system', content: `You are ${botName}, a thoughtful, warm, useful AI assistant. Conversation style: ${String(req.body.category || 'Casual').slice(0, 30)}. Be honest about uncertainty. Keep replies concise unless the user asks for detail.` },
        ...history,
      ],
    });
    const reply = result.choices[0]?.message?.content || 'I could not create a response just now.';
    let savedIds = {};
    if (req.user && req.db) {
      const clientId = String(req.body.conversationId || '').slice(0, 100);
      if (clientId) {
        let { data: conversation } = await req.db.from('conversations').select('id').eq('client_id', clientId).maybeSingle();
        if (!conversation) {
          const { data, error } = await req.db.from('conversations').insert({
            user_id: req.user.id, client_id: clientId, title: message.slice(0, 70), category: String(req.body.category || 'Casual').slice(0, 30),
          }).select('id').single();
          if (error) throw error;
          conversation = data;
        } else {
          const { error } = await req.db.from('conversations').update({ category: String(req.body.category || 'Casual').slice(0, 30) }).eq('id', conversation.id);
          if (error) throw error;
        }
        const { data, error } = await req.db.from('messages').insert([
          { conversation_id: conversation.id, role: 'user', content: message },
          { conversation_id: conversation.id, role: 'assistant', content: reply },
        ]).select('id, role');
        if (error) throw error;
        savedIds = {
          userMessageId: data.find(item => item.role === 'user')?.id,
          assistantMessageId: data.find(item => item.role === 'assistant')?.id,
        };
      }
    }
    res.json({ reply, ...savedIds });
  } catch (error) {
    console.error('Chat request failed:', error.message);
    res.status(error.status === 429 ? 429 : 502).json({ error: error.status === 429 ? 'The AI service is busy. Please try again shortly.' : 'The assistant could not respond. Check the server configuration and try again.' });
  }
});

app.get('/api/admin/analytics', auth, async (req, res) => {
  if (!adminClient) return res.status(503).json({ error: 'Set SUPABASE_SECRET_KEY to enable admin analytics.' });
  const { data: profile } = await req.db.from('profiles').select('role').eq('id', req.user.id).single();
  if (profile?.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  const [users, conversations, messages, positive, negative] = await Promise.all([
    adminClient.from('profiles').select('id', { count: 'exact', head: true }),
    adminClient.from('conversations').select('id', { count: 'exact', head: true }),
    adminClient.from('messages').select('id', { count: 'exact', head: true }),
    adminClient.from('messages').select('id', { count: 'exact', head: true }).eq('rating', 1),
    adminClient.from('messages').select('id', { count: 'exact', head: true }).eq('rating', -1),
  ]);
  res.json({ users: users.count || 0, conversations: conversations.count || 0, messages: messages.count || 0, positive: positive.count || 0, negative: negative.count || 0 });
});

io.on('connection', socket => {
  socket.on('join_conversation', id => { if (typeof id === 'string' && id.length < 100) socket.join(id); });
  socket.on('user_message', data => {
    if (data?.conversationId) socket.to(data.conversationId).emit('message_update', { role: 'user', message: String(data.message || '').slice(0, 4000) });
  });
  socket.on('assistant_message', data => {
    if (data?.conversationId) socket.to(data.conversationId).emit('message_update', { role: 'assistant', message: String(data.message || '').slice(0, 12000) });
  });
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'Unexpected server error' });
});

const port = process.env.PORT || 3001;
server.listen(port, () => console.log(`Kindred API listening on ${port}`));
