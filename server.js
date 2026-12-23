// 1. Configure custom DNS servers first to prevent SRV lookup failures
const dns = require('dns');
dns.setServers(['1.1.1.1', '8.8.8.8']);

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();

// --- MongoDB Atlas Connection ---
const MONGODB_URI =
  process.env.MONGODB_URI ||
  'mongodb+srv://satyamdb:satyam4464@cluster0.xaomi3f.mongodb.net/?appName=Cluster0';

// Event listeners to explicitly monitor and display database connection state
mongoose.connection.on('connected', () => {
  console.log('✅ Database connected successfully: mymusic');
});

mongoose.connection.on('error', (err) => {
  console.error('❌ Database connection error:', err.message);
});

mongoose.connection.on('disconnected', () => {
  console.warn('⚠️ Database disconnected.');
});

// Establish database connection with target database 'mymusic'
mongoose.connect(MONGODB_URI, {
  dbName: 'mymusic',
});

// --- Mongoose Schema & Model ---
const playlistSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    playlistId: { type: String, required: true, unique: true },
    url: { type: String, required: true },
    author: { type: String, default: '' },
    thumbnail: { type: String, default: null },
    createdAt: { type: String, default: () => new Date().toISOString() },
  },
  {
    toJSON: {
      transform: (doc, ret) => {
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

const Playlist = mongoose.model('Playlist', playlistSchema);

// --- Constants & Helper Sets ---
const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9\_-]{10,64}$/;
const PLACEHOLDER_PLAYLIST_IDS = new Set([
  'YOUR_PLAYLIST_ID',
  'PLAYLIST_ID',
  'CHANGE_ME',
  'REPLACE_WITH_PLAYLIST_ID',
]);

const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

const MAX_PLAYLIST_NAME_LENGTH = 100;
const DEFAULT_PLAYLIST_NAME = 'YouTube Playlist';
const METADATA_CACHE_TTL_MS = 10 * 60 * 1000;
const METADATA_ERROR_TTL_MS = 60 * 1000;
const OEMBED_TIMEOUT_MS = 4000;

const metadataCache = new Map();

// --- Validation and Helper Utilities ---
function parsePort(rawPort) {
  const parsed = Number.parseInt(rawPort, 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return 3000;
}

function getValidatedPlaylistId(rawValue) {
  if (typeof rawValue !== 'string') {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed || PLACEHOLDER_PLAYLIST_IDS.has(trimmed.toUpperCase())) {
    return null;
  }
  return PLAYLIST_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function extractPlaylistId(rawInput) {
  if (typeof rawInput !== 'string') {
    return null;
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }

  // Allow entering raw ID directly
  if (!trimmed.includes('/') && !trimmed.includes(':') && !trimmed.includes('?')) {
    return getValidatedPlaylistId(trimmed);
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return null;
  }

  if (!ALLOWED_YOUTUBE_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
    return null;
  }

  return getValidatedPlaylistId(parsedUrl.searchParams.get('list'));
}

function buildPlaylistUrl(playlistId) {
  return `https://www.youtube.com/playlist?list=${playlistId}`;
}

const PORT = parsePort(process.env.PORT) || 3000;
const envPlaylistId = getValidatedPlaylistId(process.env.YOUTUBE_PLAYLIST_ID);

function sanitizeThumbnailUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'i.ytimg.com' || parsed.hostname === 'img.youtube.com')
    ) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

async function getPlaylistMetadata(id) {
  const now = Date.now();
  const cached = metadataCache.get(id);
  if (cached && now < cached.expiresAt) {
    return cached.value;
  }

  const fallback = {
    playlistName: DEFAULT_PLAYLIST_NAME,
    playlistAuthor: '',
    playlistThumbnail: null,
  };

  if (!id || typeof fetch !== 'function') {
    return fallback;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OEMBED_TIMEOUT_MS);

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      buildPlaylistUrl(id)
    )}&format=json`;
    const response = await fetch(oembedUrl, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`oEmbed responded with ${response.status}`);
    }
    const data = await response.json();
    const metadata = {
      playlistName:
        typeof data.title === 'string' && data.title.trim()
          ? data.title.trim()
          : DEFAULT_PLAYLIST_NAME,
      playlistAuthor:
        typeof data.author_name === 'string' ? data.author_name.trim() : '',
      playlistThumbnail: sanitizeThumbnailUrl(data.thumbnail_url),
    };
    metadataCache.set(id, {
      value: metadata,
      expiresAt: now + METADATA_CACHE_TTL_MS,
    });
    return metadata;
  } catch {
    metadataCache.set(id, {
      value: fallback,
      expiresAt: now + METADATA_ERROR_TTL_MS,
    });
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}

async function loadPlaylists() {
  try {
    const playlists = await Playlist.find().sort({ createdAt: -1 });

    // Seed on first run if collection is completely empty and .env has a playlist configured
    if (playlists.length === 0 && envPlaylistId) {
      const metadata = await getPlaylistMetadata(envPlaylistId);
      const seeded = new Playlist({
        id: `pl_${crypto.randomUUID()}`,
        name: metadata.playlistName || DEFAULT_PLAYLIST_NAME,
        playlistId: envPlaylistId,
        url: buildPlaylistUrl(envPlaylistId),
        author: metadata.playlistAuthor,
        thumbnail: metadata.playlistThumbnail,
        createdAt: new Date().toISOString(),
      });
      await seeded.save();
      return [seeded];
    }

    return playlists;
  } catch (err) {
    console.error('Failed to load playlists from database:', err.message);
    return [];
  }
}

function validatePlaylistPayload(body) {
  if (!body || typeof body !== 'object') {
    return { error: 'Request body must be a JSON object.' };
  }

  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  if (!rawName) {
    return { error: 'Please enter a playlist name.' };
  }
  if (rawName.length > MAX_PLAYLIST_NAME_LENGTH) {
    return {
      error: `Playlist name must be ${MAX_PLAYLIST_NAME_LENGTH} characters or fewer.`,
    };
  }

  const rawLink =
    typeof body.playlistLink === 'string'
      ? body.playlistLink
      : typeof body.url === 'string'
        ? body.url
        : typeof body.playlistId === 'string'
          ? body.playlistId
          : '';
  const extractedId = extractPlaylistId(rawLink);
  if (!extractedId) {
    return {
      error:
        'Please enter a valid YouTube playlist link (e.g. https://www.youtube.com/playlist?list=...) or playlist ID.',
    };
  }

  return { name: rawName, playlistId: extractedId };
}

// --- Middleware ---
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// --- Admin Panel Route ---
app.get(['/satyamadmin', '/satyamadmin/'], (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// --- REST API Endpoints ---
app.get('/api/playlists', async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const playlists = await loadPlaylists();
    return res.json({ playlists });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/playlists', async (req, res, next) => {
  const validated = validatePlaylistPayload(req.body);
  if (validated.error) {
    return res.status(400).json({ error: validated.error });
  }

  try {
    const metadata = await getPlaylistMetadata(validated.playlistId);

    const exists = await Playlist.findOne({ playlistId: validated.playlistId });
    if (exists) {
      return res
        .status(409)
        .json({ error: 'This YouTube playlist has already been added.' });
    }

    const newPlaylist = new Playlist({
      id: `pl_${crypto.randomUUID()}`,
      name: validated.name,
      playlistId: validated.playlistId,
      url: buildPlaylistUrl(validated.playlistId),
      author: metadata.playlistAuthor,
      thumbnail: metadata.playlistThumbnail,
      createdAt: new Date().toISOString(),
    });

    await newPlaylist.save();
    return res.status(201).json({ playlist: newPlaylist });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/playlists/:id', async (req, res, next) => {
  const targetId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!targetId) {
    return res.status(400).json({ error: 'Invalid playlist entry ID.' });
  }

  const validated = validatePlaylistPayload(req.body);
  if (validated.error) {
    return res.status(400).json({ error: validated.error });
  }

  try {
    const metadata = await getPlaylistMetadata(validated.playlistId);

    const current = await Playlist.findOne({ id: targetId });
    if (!current) {
      return res.status(404).json({ error: 'Playlist not found.' });
    }

    const duplicate = await Playlist.findOne({
      id: { $ne: targetId },
      playlistId: validated.playlistId,
    });
    if (duplicate) {
      return res
        .status(409)
        .json({ error: 'Another entry already uses this YouTube playlist link.' });
    }

    const changedLink = current.playlistId !== validated.playlistId;
    current.name = validated.name;
    current.playlistId = validated.playlistId;
    current.url = buildPlaylistUrl(validated.playlistId);
    current.author = changedLink
      ? metadata.playlistAuthor
      : metadata.playlistAuthor || current.author;
    current.thumbnail = changedLink
      ? metadata.playlistThumbnail
      : metadata.playlistThumbnail || current.thumbnail;

    await current.save();
    return res.json({ playlist: current });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/playlists/:id', async (req, res, next) => {
  const targetId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!targetId) {
    return res.status(400).json({ error: 'Invalid playlist entry ID.' });
  }

  try {
    const result = await Playlist.deleteOne({ id: targetId });
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Playlist not found.' });
    }
    return res.json({ deletedId: targetId });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/config', async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const playlists = await loadPlaylists();
    const active = playlists[0];
    if (!active) {
      return res.status(503).json({
        playlistId: null,
        error:
          'No playlist configured yet. Add a playlist in /satyamadmin or set YOUTUBE_PLAYLIST_ID in .env.',
      });
    }

    return res.json({
      playlistId: active.playlistId,
      playlistName: active.name,
      playlistAuthor: active.author,
      playlistThumbnail: active.thumbnail,
    });
  } catch (err) {
    return next(err);
  }
});

// --- Static Client Files & 404 Handlers ---
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((req, res) => {
  res.status(404).type('html').send(
    '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>404 - My Music</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0B0B0F;color:#F4F4F8;font-family:system-ui,-apple-system,sans-serif;text-align:center;padding:24px}h1{margin:0 0 8px;font-size:1.5rem}p{margin:0;color:#A1A1B5}a{color:#A78BFA;text-decoration:none}a:hover{text-decoration:underline}</style></head><body><div><h1>404 &mdash; Page Not Found</h1><p>Return to <a href="/">My Music</a>.</p></div></body></html>'
  );
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }

  console.error('Server error:', err && err.message ? err.message : err);

  if (res.headersSent) {
    return next(err);
  }

  if (req.path.startsWith('/api')) {
    return res.status(500).json({ error: 'An unexpected server error occurred.' });
  }

  return res.status(500).type('text').send('An unexpected server error occurred.');
});

// --- Server Startup ---
const server = app.listen(PORT, async () => {
  console.log(`My Music server running at http://localhost:${PORT}`);
  console.log(`Admin panel available at http://localhost:${PORT}/satyamadmin`);
  try {
    const playlists = await loadPlaylists();
    if (playlists.length === 0) {
      console.warn(
        'Warning: No playlists configured yet. Add one at /satyamadmin or set YOUTUBE_PLAYLIST_ID in .env.'
      );
    }
  } catch (err) {
    console.warn('Warning: Could not check initial database status:', err.message);
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Update PORT in .env and try again.`);
  } else {
    console.error('Failed to start server:', error.message);
  }
  process.exit(1);
});
