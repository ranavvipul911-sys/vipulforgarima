// Project: Vipul - Personalized AI Chatbox for Garima
// Files included below. Follow README to deploy.

/* ---------- package.json ---------- */
{
  "name": "vipul-for-garima-backend",
  "version": "1.0.0",
  "description": "Backend for 'Vipul for Garima' AI chatbox. Express server that proxies to OpenAI and provides features like streaming, conversation memory, and a simple doc upload knowledge base.",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "nodemon server.js"
  },
  "dependencies": {
    "axios": "^1.4.0",
    "cors": "^2.8.5",
    "dotenv": "^16.0.0",
    "express": "^4.18.2"
  },
  "engines": {
    "node": ">=18"
  }
}


/* ---------- .env.example ---------- */
# Copy to .env and fill values
OPENAI_API_KEY=sk-REPLACE_WITH_YOUR_KEY
OPENAI_MODEL=gpt-4o-mini
PORT=3000
# If deploying to platforms like Vercel/Render set NODE_ENV=production


/* ---------- server.js ---------- */
const express = require('express');
const axios = require('axios');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const PORT = process.env.PORT || 3000;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';

if (!OPENAI_API_KEY) {
  console.warn('WARNING: OPENAI_API_KEY not set. The server will reject requests that need the OpenAI API.\nSet OPENAI_API_KEY in .env before running.');
}

// Simple in-memory conversation store and docs store (for demo). Replace with Redis / DB for production.
const CONVERSATIONS = {}; // key: convId -> [{role, content, timestamp}, ...]
const DOCS = {}; // key: docId -> {title, text, uploadedAt}

// Utility: build system prompt with personalization for Garima
function systemPrompt() {
  return `You are "Vipul" — a friendly, helpful AI assistant created personally for Garima. \nWhen the site is opened by Garima, the assistant must greet her with exactly: "Hello, Garima Ji I'm Vipul Joki Sirf Aapka Hai".\nYou should act with warmth and politeness (use honorifics when appropriate).\nYou may use web knowledge and general knowledge to answer questions. If the user asks about sensitive legal/medical/financial matters, give safe, non-professional advice and recommend consulting a qualified expert.\nAlways protect Garima's privacy and do not request sensitive personal details.\n`; 
}

// Endpoint: health
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// Endpoint: create conversation
app.post('/api/conversations', (req, res) => {
  const id = `conv_${Date.now()}_${Math.random().toString(36).slice(2,8)}`;
  CONVERSATIONS[id] = [];
  res.json({ id });
});

// Endpoint: list docs
app.get('/api/docs', (req, res) => {
  res.json(Object.entries(DOCS).map(([id, doc]) => ({ id, ...doc })));
});

// Endpoint: upload a simple doc (text) to be used as personal knowledge (demo)
app.post('/api/docs', (req, res) => {
  const { title, text } = req.body || {};
  if (!title || !text) return res.status(400).json({ error: 'title and text required' });
  const id = `doc_${Date.now()}_${Math.random().toString(36).slice(2,8)}`;
  DOCS[id] = { title, text, uploadedAt: new Date().toISOString() };
  res.json({ id });
});

// Helper: assemble messages for the model, optionally prepending doc content (very simple retrieval)
function buildMessages(userMessages, convId, docIds=[]) {
  const messages = [];
  messages.push({ role: 'system', content: systemPrompt() });

  // Include doc texts (concise) at the top as assistant context
  for (const docId of docIds) {
    if (DOCS[docId]) {
      messages.push({ role: 'system', content: `Reference Document (${DOCS[docId].title}): ${DOCS[docId].text}` });
    }
  }

  // include conversation history if available (simple)
  if (convId && CONVERSATIONS[convId]) {
    for (const m of CONVERSATIONS[convId]) {
      messages.push({ role: m.role, content: m.content });
    }
  }

  // finally include user messages passed in
  for (const m of userMessages) {
    messages.push(m);
  }
  return messages;
}

// Endpoint: chat (non-streaming)
app.post('/api/chat', async (req, res) => {
  try {
    const { convId, messages = [], docIds = [] } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ error: 'messages array required' });

    const assembled = buildMessages(messages, convId, docIds);

    // Persist user messages into conversation
    if (convId) {
      for (const m of messages) {
        CONVERSATIONS[convId].push({ role: m.role, content: m.content, timestamp: new Date().toISOString() });
      }
    }

    if (!OPENAI_API_KEY) return res.status(500).json({ error: 'OPENAI_API_KEY not configured on server' });

    // Call OpenAI Chat Completions
    const resp = await axios.post('https://api.openai.com/v1/chat/completions', {
      model: OPENAI_MODEL,
      messages: assembled,
      temperature: 0.7,
      max_tokens: 800
    }, {
      headers: {
        'Authorization': `Bearer ${OPENAI_API_KEY}`,
        'Content-Type': 'application/json'
      }
    });

    const assistantReply = resp.data.choices?.[0]?.message?.content || '';

    // Save assistant reply in convo
    if (convId) {
      CONVERSATIONS[convId].push({ role: 'assistant', content: assistantReply, timestamp: new Date().toISOString() });
    }

    res.json({ reply: assistantReply, raw: resp.data });
  } catch (err) {
    console.error(err?.response?.data || err.message || err);
    res.status(500).json({ error: 'OpenAI request failed', detail: err?.response?.data || err.message });
  }
});

// Endpoint: chat with streaming (SSE)
app.post('/api/chat/stream', async (req, res) => {
  try {
    const { convId, messages = [], docIds = [] } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ error: 'messages array required' });
    if (!OPENAI_API_KEY) return res.status(500).json({ error: 'OPENAI_API_KEY not configured on server' });

    const assembled = buildMessages(messages, convId, docIds);

    // Persist user messages
    if (convId) {
      for (const m of messages) {
        CONVERSATIONS[convId].push({ role: m.role, content: m.content, timestamp: new Date().toISOString() });
      }
    }

    // Prepare SSE
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.flushHeaders();

    // Stream via OpenAI streaming param (if supported)
    const openaiResp = await axios({
      method: 'post',
      url: 'https://api.openai.com/v1/chat/completions',
      headers: {
        'Authorization': `Bearer ${OPENAI_API_KEY}`,
        'Content-Type': 'application/json'
      },
      data: {
        model: OPENAI_MODEL,
        messages: assembled,
        temperature: 0.7,
        max_tokens: 800,
        stream: true
      },
      responseType: 'stream'
    });

    let assistantAccum = '';

    openaiResp.data.on('data', (chunk) => {
      const str = chunk.toString('utf8');
      // OpenAI stream sends lines starting with 'data: '
      const parts = str.split('\n\n');
      for (const p of parts) {
        if (p.startsWith('data: ')) {
          const d = p.replace(/^data: /, '').trim();
          if (d === '[DONE]') {
            res.write(`event: done\ndata: [DONE]\n\n`);
            // save assistant reply
            if (convId) {
              CONVERSATIONS[convId].push({ role: 'assistant', content: assistantAccum, timestamp: new Date().toISOString() });
            }
            res.end();
            return;
          }
          try {
            const parsed = JSON.parse(d);
            const delta = parsed.choices?.[0]?.delta?.content || '';
            if (delta) {
              assistantAccum += delta;
              // send chunk to client
              res.write(`data: ${delta}\n\n`);
            }
          } catch (e) {
            // ignore non-json or parse errors
          }
        }
      }
    });

    openaiResp.data.on('end', () => {
      // stream finished
      if (!res.writableEnded) res.end();
    });

    openaiResp.data.on('error', (err) => {
      console.error('stream error', err);
      if (!res.writableEnded) res.end();
    });

  } catch (err) {
    console.error('stream setup failed', err?.response?.data || err.message || err);
    res.status(500).json({ error: 'stream setup failed', detail: err?.response?.data || err.message });
  }
});

// Static frontend (optional) - serve a minimal index that triggers greeting
app.get('/', (req, res) => {
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Vipul for Garima</title></head><body>
  <h1>Vipul — Personalized Chat for Garima</h1>
  <p>Open the frontend client to chat. This backend provides /api/chat and /api/chat/stream endpoints.</p>
</body></html>`);
});

app.listen(PORT, () => {
  console.log(`Vipul backend running on port ${PORT}`);
});


/* ---------- README.md ---------- */

# Vipul — Personalized AI Chatbox Backend

This repository contains a simple Node.js + Express backend that proxies chat requests to an LLM provider (e.g. OpenAI). It's built and pre-configured so the assistant identifies as "Vipul" and is personalized for Garima with a required greeting.

## Features
- Chat endpoint (`/api/chat`) — non-streaming responses
- Streaming chat endpoint (`/api/chat/stream`) — SSE streaming of token deltas
- Simple in-memory conversation storage (use Redis or a DB in production)
- Simple document upload endpoint (`/api/docs`) to include user-provided documents into prompt context
- System prompt prefilled with explicit greeting: `Hello, Garima Ji I'm Vipul Joki Sirf Aapka Hai`

## How to use
1. Copy `.env.example` to `.env` and set `OPENAI_API_KEY` and optionally `OPENAI_MODEL`.
2. `npm install`
3. `npm run dev` (requires nodemon) or `npm start`

### Example: non-streaming chat request
POST `/api/chat` with JSON body:
```
{
  "convId": "conv_...",    // optional: create via /api/conversations
  "messages": [{"role":"user","content":"Hello Vipul! Tell me a joke."}],
  "docIds": []
}
```

### Example: streaming chat (client-side via EventSource)
Connect to `/api/chat/stream` via POST (fetch + ReadableStream) — the endpoint returns SSE `data:` frames with deltas and a final `event: done`.

## Notes & Next steps
- **Persistence**: This demo stores data in-memory. Replace with Redis, PostgreSQL, or another DB for production.
- **Security**: Don't commit your API key to GitHub. Use environment variables on your hosting platform.
- **Frontend**: You can build a lightweight React frontend that connects to these endpoints. The frontend should show the initial greeting when Garima visits and begin a conversation session.
- **Knowledge & Search**: For "all details" and web knowledge you can add a web-search integration (SerpAPI, Google CSE) and a vector database (Pinecone/Weaviate) for RAG. This template includes a basic doc upload flow to simulate personal knowledge.

## Deploying (suggestions)
- Deploy to Vercel / Render / Railway / Heroku by setting environment variables (OPENAI_API_KEY).
- If you prefer a static frontend + serverless functions, implement the `chat` endpoints as serverless functions and deploy both frontend and functions together.

---

// End of files
