const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();

const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9_-]{10,64}$/;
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
const DATA_DIR = path.join(__dirname, 'data');
const PLAYLISTS_FILE = path.join(DATA_DIR, 'playlists.json');
const MAX_PLAYLIST_NAME_LENGTH = 100;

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

  // Allow pasting a raw playlist ID directly.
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

const PORT = 3000 || parsePort(process.env.PORT);
const envPlaylistId = getValidatedPlaylistId(process.env.YOUTUBE_PLAYLIST_ID);

const DEFAULT_PLAYLIST_NAME = 'YouTube Playlist';
const METADATA_CACHE_TTL_MS = 10 * 60 * 1000;
const METADATA_ERROR_TTL_MS = 60 * 1000;
const OEMBED_TIMEOUT_MS = 4000;

const metadataCache = new Map();
let writeChain = Promise.resolve();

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

function normalizeStoredPlaylist(entry) {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : '';
  const playlistId = getValidatedPlaylistId(entry.playlistId);
  const name =
    typeof entry.name === 'string' && entry.name.trim()
      ? entry.name.trim().slice(0, MAX_PLAYLIST_NAME_LENGTH)
      : '';
  if (!id || !playlistId || !name) {
    return null;
  }
  return {
    id,
    name,
    playlistId,
    url: buildPlaylistUrl(playlistId),
    author: typeof entry.author === 'string' ? entry.author.trim() : '',
    thumbnail: sanitizeThumbnailUrl(entry.thumbnail),
    createdAt:
      typeof entry.createdAt === 'string' && entry.createdAt.trim()
        ? entry.createdAt
        : new Date().toISOString(),
  };
}

async function persistPlaylists(playlists) {
  await fs.promises.mkdir(DATA_DIR, { recursive: true });
  const tempPath = `${PLAYLISTS_FILE}.tmp`;
  const serialized = JSON.stringify(playlists, null, 2);
  await fs.promises.writeFile(tempPath, serialized, 'utf8');
  try {
    await fs.promises.rename(tempPath, PLAYLISTS_FILE);
  } catch (err) {
    await fs.promises.unlink(tempPath).catch(() => {});
    throw err;
  }
}

function queueWrite(operation) {
  const result = writeChain.then(operation, operation);
  writeChain = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

async function loadPlaylists() {
  try {
    const raw = await fs.promises.readFile(PLAYLISTS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map(normalizeStoredPlaylist).filter(Boolean);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to read playlists store:', err.message);
      return [];
    }
  }

  // First run: seed playlists.json from .env YOUTUBE_PLAYLIST_ID if configured.
  if (!envPlaylistId) {
    return [];
  }

  const metadata = await getPlaylistMetadata(envPlaylistId);
  const seeded = [
    {
      id: `pl_${crypto.randomUUID()}`,
      name: metadata.playlistName || DEFAULT_PLAYLIST_NAME,
      playlistId: envPlaylistId,
      url: buildPlaylistUrl(envPlaylistId),
      author: metadata.playlistAuthor,
      thumbnail: metadata.playlistThumbnail,
      createdAt: new Date().toISOString(),
    },
  ];
  await persistPlaylists(seeded);
  return seeded;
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

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // YouTube embeds require a valid origin referrer to authorize playback.
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get(['/satyamadmin', '/satyamadmin/'], (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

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
    const outcome = await queueWrite(async () => {
      const playlists = await loadPlaylists();
      if (playlists.some((item) => item.playlistId === validated.playlistId)) {
        return { conflict: true };
      }

      const newPlaylist = {
        id: `pl_${crypto.randomUUID()}`,
        name: validated.name,
        playlistId: validated.playlistId,
        url: buildPlaylistUrl(validated.playlistId),
        author: metadata.playlistAuthor,
        thumbnail: metadata.playlistThumbnail,
        createdAt: new Date().toISOString(),
      };

      const updated = [newPlaylist, ...playlists];
      await persistPlaylists(updated);
      return { playlist: newPlaylist };
    });

    if (outcome.conflict) {
      return res
        .status(409)
        .json({ error: 'This YouTube playlist has already been added.' });
    }

    return res.status(201).json({ playlist: outcome.playlist });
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
    const outcome = await queueWrite(async () => {
      const playlists = await loadPlaylists();
      const index = playlists.findIndex((item) => item.id === targetId);
      if (index === -1) {
        return { notFound: true };
      }

      const duplicate = playlists.some(
        (item, idx) => idx !== index && item.playlistId === validated.playlistId
      );
      if (duplicate) {
        return { conflict: true };
      }

      const current = playlists[index];
      const changedLink = current.playlistId !== validated.playlistId;
      const updatedItem = {
        ...current,
        name: validated.name,
        playlistId: validated.playlistId,
        url: buildPlaylistUrl(validated.playlistId),
        author: changedLink
          ? metadata.playlistAuthor
          : metadata.playlistAuthor || current.author,
        thumbnail: changedLink
          ? metadata.playlistThumbnail
          : metadata.playlistThumbnail || current.thumbnail,
      };

      playlists[index] = updatedItem;
      await persistPlaylists(playlists);
      return { playlist: updatedItem };
    });

    if (outcome.notFound) {
      return res.status(404).json({ error: 'Playlist not found.' });
    }
    if (outcome.conflict) {
      return res
        .status(409)
        .json({ error: 'Another entry already uses this YouTube playlist link.' });
    }

    return res.json({ playlist: outcome.playlist });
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
    const outcome = await queueWrite(async () => {
      const playlists = await loadPlaylists();
      const nextList = playlists.filter((item) => item.id !== targetId);
      if (nextList.length === playlists.length) {
        return { notFound: true };
      }
      await persistPlaylists(nextList);
      return { deletedId: targetId };
    });

    if (outcome.notFound) {
      return res.status(404).json({ error: 'Playlist not found.' });
    }

    return res.json({ deletedId: outcome.deletedId });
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
    console.warn('Warning: Could not initialize playlists store:', err.message);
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
