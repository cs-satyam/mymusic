(() => {
  'use strict';

  const PLAYLISTS_ENDPOINT = '/api/playlists';
  const YOUTUBE_API_URL = 'https://www.youtube.com/iframe_api';
  const API_SCRIPT_ID = 'youtube-iframe-api-script';
  const SEEK_STEP_SECONDS = 10;
  const PROGRESS_POLL_MS = 250;
  const API_LOAD_TIMEOUT_MS = 12000;
  const PLAYER_READY_TIMEOUT_MS = 12000;
  const AUTOPLAY_CHECK_MS = 2800;
  const ERROR_SKIP_DELAY_MS = 1600;
  const DEFAULT_VOLUME = 80;
  const DEFAULT_PLAYLIST_LABEL = 'YouTube Playlist';

  const elements = {
    statusBadge: document.getElementById('statusBadge'),
    statusText: document.getElementById('statusText'),
    noticeBanner: document.getElementById('noticeBanner'),
    noticeMessage: document.getElementById('noticeMessage'),
    retryBtn: document.getElementById('retryBtn'),
    homeView: document.getElementById('homeView'),
    homeEmptyState: document.getElementById('homeEmptyState'),
    homeEmptyTitle: document.getElementById('homeEmptyTitle'),
    homeEmptySubtitle: document.getElementById('homeEmptySubtitle'),
    homePlaylistGrid: document.getElementById('homePlaylistGrid'),
    playerView: document.getElementById('playerView'),
    backToHomeBtn: document.getElementById('backToHomeBtn'),
    playerHeaderPlaylist: document.getElementById('playerHeaderPlaylist'),
    playerPlaceholder: document.getElementById('playerPlaceholder'),
    placeholderTitle: document.getElementById('placeholderTitle'),
    placeholderSubtitle: document.getElementById('placeholderSubtitle'),
    trackThumbnail: document.getElementById('trackThumbnail'),
    trackThumbFallback: document.getElementById('trackThumbFallback'),
    playlistName: document.getElementById('playlistName'),
    trackCounter: document.getElementById('trackCounter'),
    trackTitle: document.getElementById('trackTitle'),
    trackAuthor: document.getElementById('trackAuthor'),
    progressSlider: document.getElementById('progressSlider'),
    currentTime: document.getElementById('currentTime'),
    totalDuration: document.getElementById('totalDuration'),
    prevBtn: document.getElementById('prevBtn'),
    back10Btn: document.getElementById('back10Btn'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    playIcon: document.getElementById('playIcon'),
    pauseIcon: document.getElementById('pauseIcon'),
    stopBtn: document.getElementById('stopBtn'),
    forward10Btn: document.getElementById('forward10Btn'),
    nextBtn: document.getElementById('nextBtn'),
    muteBtn: document.getElementById('muteBtn'),
    volHighIcon: document.getElementById('volHighIcon'),
    volLowIcon: document.getElementById('volLowIcon'),
    volMutedIcon: document.getElementById('volMutedIcon'),
    volumeSlider: document.getElementById('volumeSlider'),
    volumeValue: document.getElementById('volumeValue'),
  };

  const state = {
    playlists: [],
    playlistId: null,
    playlistName: DEFAULT_PLAYLIST_LABEL,
    playlistAuthor: '',
    playlistThumbnail: null,
    loadedPlaylistId: null,
    activeView: 'home',
    hasOpenedPlayer: false,
    pendingAutoStart: false,
    player: null,
    isPlayerReady: false,
    isApiLoading: false,
    isSeeking: false,
    isStopped: false,
    isEnded: false,
    isFatalError: false,
    lastVolume: DEFAULT_VOLUME,
    currentVideoId: '',
    currentPlaylistIndex: 0,
    consecutiveErrors: 0,
    noticeKind: null,
    progressTimer: null,
    apiLoadTimer: null,
    readyTimer: null,
    autoplayTimer: null,
    errorSkipTimer: null,
    metadataRetryTimer: null,
  };

  function setStatus(stateKey, label) {
    elements.statusBadge.dataset.state = stateKey;
    elements.statusText.textContent = label;
  }

  function showNotice(message, options = {}) {
    const { tone = 'info', kind = 'general', showRetry = false } = options;
    state.noticeKind = kind;
    elements.noticeBanner.dataset.tone = tone;
    elements.noticeMessage.textContent = message;
    elements.retryBtn.hidden = !showRetry;
    elements.noticeBanner.hidden = false;
  }

  function hideNotice() {
    state.noticeKind = null;
    elements.noticeBanner.hidden = true;
    elements.retryBtn.hidden = true;
    elements.noticeMessage.textContent = '';
  }

  function clearNoticeIf(kinds) {
    if (state.noticeKind && kinds.includes(state.noticeKind)) {
      hideNotice();
    }
  }

  function showPlaceholder(title, subtitle) {
    elements.placeholderTitle.textContent = title;
    elements.placeholderSubtitle.textContent = subtitle;
    elements.playerPlaceholder.hidden = false;
  }

  function hidePlaceholder() {
    elements.playerPlaceholder.hidden = true;
  }

  function setControlsEnabled(enabled) {
    elements.prevBtn.disabled = !enabled;
    elements.back10Btn.disabled = !enabled;
    elements.playPauseBtn.disabled = !enabled;
    elements.stopBtn.disabled = !enabled;
    elements.forward10Btn.disabled = !enabled;
    elements.nextBtn.disabled = !enabled;
    elements.muteBtn.disabled = !enabled;
    elements.volumeSlider.disabled = !enabled;

    if (!enabled) {
      elements.progressSlider.disabled = true;
    }
  }

  function setPlayPauseIcon(isPlaying) {
    elements.playIcon.hidden = isPlaying;
    elements.pauseIcon.hidden = !isPlaying;
    elements.playPauseBtn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
  }

  function setSliderFill(slider, percent) {
    const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
    slider.style.setProperty('--fill', `${clamped}%`);
  }

  function formatTime(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
      return '0:00';
    }
    const whole = Math.floor(totalSeconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const seconds = whole % 60;

    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }

  function clearTimers() {
    stopProgressTimer();
    clearTimeout(state.apiLoadTimer);
    clearTimeout(state.readyTimer);
    clearTimeout(state.autoplayTimer);
    clearTimeout(state.errorSkipTimer);
    clearTimeout(state.metadataRetryTimer);
    state.apiLoadTimer = null;
    state.readyTimer = null;
    state.autoplayTimer = null;
    state.errorSkipTimer = null;
    state.metadataRetryTimer = null;
  }

  function stopProgressTimer() {
    if (state.progressTimer) {
      clearInterval(state.progressTimer);
      state.progressTimer = null;
    }
  }

  function startProgressTimer() {
    stopProgressTimer();
    updateProgressUI();
    state.progressTimer = setInterval(updateProgressUI, PROGRESS_POLL_MS);
  }

  function safeGetCurrentTime() {
    if (!state.player || typeof state.player.getCurrentTime !== 'function') {
      return 0;
    }
    try {
      const value = state.player.getCurrentTime();
      return Number.isFinite(value) && value >= 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  function safeGetDuration() {
    if (!state.player || typeof state.player.getDuration !== 'function') {
      return 0;
    }
    try {
      const value = state.player.getDuration();
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  function safeGetPlayerState() {
    if (!state.player || typeof state.player.getPlayerState !== 'function') {
      return -1;
    }
    try {
      return state.player.getPlayerState();
    } catch {
      return -1;
    }
  }

  function safeGetPlaylist() {
    if (!state.player || typeof state.player.getPlaylist !== 'function') {
      return [];
    }
    try {
      const list = state.player.getPlaylist();
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function safeGetPlaylistIndex() {
    if (!state.player || typeof state.player.getPlaylistIndex !== 'function') {
      return -1;
    }
    try {
      const index = state.player.getPlaylistIndex();
      return Number.isInteger(index) && index >= 0 ? index : -1;
    } catch {
      return -1;
    }
  }

  function safeGetVideoData() {
    if (!state.player || typeof state.player.getVideoData !== 'function') {
      return null;
    }
    try {
      return state.player.getVideoData();
    } catch {
      return null;
    }
  }

  function updateThumbnail(videoId) {
    if (!videoId) {
      state.currentVideoId = '';
      elements.trackThumbnail.hidden = true;
      elements.trackThumbnail.removeAttribute('src');
      elements.trackThumbFallback.hidden = false;
      return;
    }

    if (videoId === state.currentVideoId && !elements.trackThumbnail.hidden) {
      return;
    }

    state.currentVideoId = videoId;
    elements.trackThumbnail.src = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
    elements.trackThumbnail.hidden = false;
    elements.trackThumbFallback.hidden = true;
  }

  function createMusicNoteSvg(size = 44) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const p = document.createElementNS(svgNS, 'path');
    p.setAttribute('d', 'M9 18V5l12-2v13');
    const c1 = document.createElementNS(svgNS, 'circle');
    c1.setAttribute('cx', '6');
    c1.setAttribute('cy', '18');
    c1.setAttribute('r', '3');
    const c2 = document.createElementNS(svgNS, 'circle');
    c2.setAttribute('cx', '18');
    c2.setAttribute('cy', '16');
    c2.setAttribute('r', '3');
    svg.append(p, c1, c2);
    return svg;
  }

  function createPlayIconSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');

    const poly = document.createElementNS(svgNS, 'polygon');
    poly.setAttribute('points', '6 4 20 12 6 20 6 4');
    svg.appendChild(poly);
    return svg;
  }

  function setSelectedPlaylist(playlist) {
    state.playlistId = playlist.playlistId;
    state.playlistName =
      typeof playlist.name === 'string' && playlist.name.trim()
        ? playlist.name.trim()
        : DEFAULT_PLAYLIST_LABEL;
    state.playlistAuthor =
      typeof playlist.author === 'string' ? playlist.author.trim() : '';
    state.playlistThumbnail =
      typeof playlist.thumbnail === 'string' && playlist.thumbnail.trim()
        ? playlist.thumbnail.trim()
        : null;

    elements.playerHeaderPlaylist.textContent = state.playlistName;
    elements.playlistName.textContent = state.playlistName;
  }

  function renderHomePlaylists() {
    const count = state.playlists.length;
    elements.homePlaylistGrid.dataset.count = String(count);
    elements.homePlaylistGrid.textContent = '';

    if (count === 0) {
      elements.homePlaylistGrid.hidden = true;
      elements.homeEmptyState.hidden = false;
      elements.homeEmptyTitle.textContent = 'No playlists yet';
      elements.homeEmptySubtitle.textContent =
        'Add a playlist name and YouTube link in /satyamadmin to display it here.';
      return;
    }

    elements.homeEmptyState.hidden = true;
    elements.homePlaylistGrid.hidden = false;

    for (const playlist of state.playlists) {
      const card = document.createElement('article');
      card.className = 'view-card home-card';

      const artWrap = document.createElement('div');
      artWrap.className = 'home-artwork-wrap';
      if (playlist.thumbnail) {
        const img = document.createElement('img');
        img.className = 'home-artwork';
        img.src = playlist.thumbnail;
        img.alt = `${playlist.name} cover artwork`;
        img.loading = 'lazy';
        img.addEventListener('error', () => {
          artWrap.textContent = '';
          const fallback = document.createElement('div');
          fallback.className = 'home-artwork-fallback';
          fallback.appendChild(createMusicNoteSvg(count === 1 ? 54 : 40));
          artWrap.appendChild(fallback);
        });
        artWrap.appendChild(img);
      } else {
        const fallback = document.createElement('div');
        fallback.className = 'home-artwork-fallback';
        fallback.appendChild(createMusicNoteSvg(count === 1 ? 54 : 40));
        artWrap.appendChild(fallback);
      }

      const content = document.createElement('div');
      content.className = 'home-content';

      const eyebrow = document.createElement('span');
      eyebrow.className = 'home-eyebrow';
      eyebrow.textContent = 'Playlist';

      const title = document.createElement('h2');
      title.className = 'home-playlist-title';
      title.textContent = playlist.name;

      const author = document.createElement('p');
      author.className = 'home-playlist-author';
      author.textContent = playlist.author ? `by ${playlist.author}` : 'YouTube Playlist';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'home-play-btn';
      playBtn.dataset.playlistId = playlist.playlistId;

      const labelSpan = document.createElement('span');
      labelSpan.className = 'home-play-label';
      labelSpan.textContent = getHomeButtonLabel(playlist.playlistId);

      playBtn.append(createPlayIconSvg(), labelSpan);
      playBtn.addEventListener('click', () => handleOpenPlaylist(playlist));

      content.append(eyebrow, title, author, playBtn);

      if (count === 1) {
        const hint = document.createElement('p');
        hint.className = 'home-hint';
        hint.textContent = 'Tap Play to open the music player';
        content.appendChild(hint);
      }

      card.append(artWrap, content);
      elements.homePlaylistGrid.appendChild(card);
    }
  }

  function getHomeButtonLabel(playlistId) {
    if (
      state.hasOpenedPlayer &&
      state.isPlayerReady &&
      !state.isStopped &&
      !state.isEnded &&
      state.loadedPlaylistId === playlistId
    ) {
      return 'Resume Playing';
    }
    return 'Play';
  }

  function setHomePlayLabel() {
    const buttons = elements.homePlaylistGrid.querySelectorAll('.home-play-btn');
    for (const btn of buttons) {
      const label = btn.querySelector('.home-play-label');
      if (label) {
        label.textContent = getHomeButtonLabel(btn.dataset.playlistId);
      }
    }
  }

  function showHomeView() {
    if (state.isPlayerReady && state.player) {
      const playerState = safeGetPlayerState();
      if (
        window.YT &&
        (playerState === window.YT.PlayerState.PLAYING ||
          playerState === window.YT.PlayerState.BUFFERING)
      ) {
        try {
          state.player.pauseVideo();
        } catch {
          // Ignore pause errors during view transition.
        }
      }
    }

    clearTimeout(state.autoplayTimer);
    stopProgressTimer();
    state.activeView = 'home';
    elements.playerView.hidden = true;
    elements.homeView.hidden = false;
    setHomePlayLabel();
  }

  function showPlayerView() {
    state.activeView = 'player';
    state.hasOpenedPlayer = true;
    elements.homeView.hidden = true;
    elements.playerView.hidden = false;
  }

  function handleOpenPlaylist(playlist) {
    if (!playlist || !playlist.playlistId) {
      return;
    }

    if (!navigator.onLine) {
      setStatus('offline', 'Offline');
      showNotice(
        'No internet connection detected. Connect to the internet and click Retry.',
        { tone: 'error', kind: 'offline', showRetry: true }
      );
      return;
    }

    const switchingPlaylist = Boolean(
      state.loadedPlaylistId && state.loadedPlaylistId !== playlist.playlistId
    );

    setSelectedPlaylist(playlist);
    clearNoticeIf(['end', 'autoplay', 'offline', 'track']);
    showPlayerView();

    if (state.isFatalError) {
      handleRetry();
      return;
    }

    if (!state.player) {
      state.loadedPlaylistId = playlist.playlistId;
      state.pendingAutoStart = true;
      if (window.YT && typeof window.YT.Player === 'function') {
        createPlayer(true);
      } else {
        loadYouTubeApi(true);
      }
      return;
    }

    if (!state.isPlayerReady) {
      state.loadedPlaylistId = playlist.playlistId;
      state.pendingAutoStart = true;
      return;
    }

    if (switchingPlaylist) {
      state.loadedPlaylistId = playlist.playlistId;
      state.isStopped = false;
      state.isEnded = false;
      state.consecutiveErrors = 0;
      state.currentPlaylistIndex = 0;
      elements.trackCounter.hidden = true;
      elements.trackTitle.textContent = 'Loading track...';
      elements.trackAuthor.textContent = state.playlistAuthor || 'Loading from YouTube...';
      updateThumbnail('');
      updateProgressUI(0);
      setStatus('buffering', 'Loading...');

      try {
        state.player.loadPlaylist({
          listType: 'playlist',
          list: playlist.playlistId,
          index: 0,
          startSeconds: 0,
        });
        scheduleMetadataRefresh();
      } catch {
        handleRetry();
      }
      return;
    }

    // Resume or restart playback seamlessly inside the single existing player instance.
    startPlaybackFromUserAction();
  }

  function updateTrackInfo() {
    elements.playlistName.textContent = state.playlistName || DEFAULT_PLAYLIST_LABEL;

    if (!state.isPlayerReady || !state.player) {
      return;
    }

    const playlist = safeGetPlaylist();
    const index = safeGetPlaylistIndex();
    if (index >= 0) {
      state.currentPlaylistIndex = index;
    }

    if (playlist.length > 0 && index >= 0) {
      elements.trackCounter.textContent = `Track ${index + 1} of ${playlist.length}`;
      elements.trackCounter.hidden = false;
    } else {
      elements.trackCounter.hidden = true;
    }

    const data = safeGetVideoData();
    const title = data && typeof data.title === 'string' ? data.title.trim() : '';
    const author = data && typeof data.author === 'string' ? data.author.trim() : '';
    const videoId = data && typeof data.video_id === 'string' ? data.video_id.trim() : '';

    if (title) {
      elements.trackTitle.textContent = title;
      elements.trackTitle.title = title;
    } else if (playlist.length > 0 && index >= 0) {
      elements.trackTitle.textContent = `Track ${index + 1}`;
      elements.trackTitle.removeAttribute('title');
    } else {
      elements.trackTitle.textContent = 'Ready to play';
      elements.trackTitle.removeAttribute('title');
    }

    if (author) {
      elements.trackAuthor.textContent = author;
    } else if (state.isStopped) {
      elements.trackAuthor.textContent = 'Stopped — press Play to listen';
    } else {
      elements.trackAuthor.textContent = 'Press Play to start the playlist';
    }

    if (videoId) {
      updateThumbnail(videoId);
    } else if (playlist.length > 0 && index >= 0 && playlist[index]) {
      updateThumbnail(playlist[index]);
    } else {
      updateThumbnail('');
    }
  }

  function scheduleMetadataRefresh() {
    clearTimeout(state.metadataRetryTimer);
    state.metadataRetryTimer = setTimeout(() => {
      updateTrackInfo();
      updateProgressUI();
    }, 550);
  }

  function updateProgressUI(overrideTime) {
    if (state.isSeeking) {
      return;
    }

    const duration = safeGetDuration();
    const current = Number.isFinite(overrideTime)
      ? Math.max(0, overrideTime)
      : state.isStopped
        ? 0
        : safeGetCurrentTime();

    if (duration > 0) {
      const clamped = Math.min(duration, Math.max(0, current));
      elements.progressSlider.max = String(duration);
      elements.progressSlider.value = String(clamped);
      elements.progressSlider.disabled = !state.isPlayerReady;
      setSliderFill(elements.progressSlider, (clamped / duration) * 100);
      elements.currentTime.textContent = formatTime(clamped);
      elements.totalDuration.textContent = formatTime(duration);
    } else {
      elements.progressSlider.max = '100';
      elements.progressSlider.value = '0';
      elements.progressSlider.disabled = true;
      setSliderFill(elements.progressSlider, 0);
      elements.currentTime.textContent = formatTime(current);
      elements.totalDuration.textContent = '0:00';
    }
  }

  function updateVolumeUI(volume, isMuted) {
    const safeVol = Math.min(100, Math.max(0, Math.round(Number(volume) || 0)));
    const effectiveMuted = Boolean(isMuted) || safeVol === 0;
    const displayVol = effectiveMuted ? 0 : safeVol;

    elements.volumeSlider.value = String(displayVol);
    setSliderFill(elements.volumeSlider, displayVol);
    elements.volumeValue.textContent = `${displayVol}%`;

    elements.volHighIcon.hidden = effectiveMuted || safeVol < 50;
    elements.volLowIcon.hidden = effectiveMuted || safeVol >= 50;
    elements.volMutedIcon.hidden = !effectiveMuted;

    elements.muteBtn.setAttribute('aria-label', effectiveMuted ? 'Unmute' : 'Mute');
    elements.muteBtn.setAttribute('aria-pressed', String(effectiveMuted));
  }

  function destroyPlayerInstance() {
    if (state.player && typeof state.player.destroy === 'function') {
      try {
        state.player.destroy();
      } catch {
        // Ignore teardown errors when re-initializing after a fatal failure.
      }
    }
    state.player = null;
    state.isPlayerReady = false;
  }

  async function fetchPlaylists() {
    setStatus('loading', 'Loading');
    showPlaceholder(
      'Preparing your playlist',
      'Loading playlists from the server...'
    );

    let response;
    let payload = null;

    try {
      response = await fetch(PLAYLISTS_ENDPOINT, { cache: 'no-store' });
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        payload = await response.json();
      }
    } catch {
      setStatus('error', 'Server error');
      elements.homePlaylistGrid.hidden = true;
      elements.homeEmptyState.hidden = false;
      elements.homeEmptyTitle.textContent = 'Unable to connect';
      elements.homeEmptySubtitle.textContent =
        'Check that the Node.js server is running and click Retry.';
      elements.trackTitle.textContent = 'Unable to connect';
      elements.trackAuthor.textContent = 'Check that the Node.js server is running';
      showPlaceholder(
        'Server connection failed',
        'Could not load playlists from /api/playlists. Make sure the server is running.'
      );
      showNotice(
        'Could not reach the server to load playlists. Ensure the server is running and click Retry.',
        { tone: 'error', kind: 'config', showRetry: true }
      );
      return null;
    }

    if (!response.ok || !payload || !Array.isArray(payload.playlists)) {
      const errorMessage =
        (payload && payload.error) || 'Failed to load playlists from the server.';
      setStatus('error', 'Error');
      showNotice(errorMessage, { tone: 'error', kind: 'config', showRetry: true });
      return null;
    }

    clearNoticeIf(['config']);
    return payload.playlists;
  }

  function loadYouTubeApi(createOnReady = false) {
    if (window.YT && typeof window.YT.Player === 'function') {
      if (createOnReady) {
        createPlayer(state.pendingAutoStart);
      }
      return;
    }

    if (state.isApiLoading) {
      return;
    }

    state.isApiLoading = true;
    if (state.activeView === 'player') {
      setStatus('loading', 'Loading API');
      showPlaceholder(
        'Loading YouTube player',
        'Connecting to the official YouTube IFrame Player API...'
      );
    }

    const existingScript = document.getElementById(API_SCRIPT_ID);
    if (existingScript) {
      existingScript.remove();
    }

    window.onYouTubeIframeAPIReady = () => {
      state.isApiLoading = false;
      clearTimeout(state.apiLoadTimer);
      state.apiLoadTimer = null;
      clearNoticeIf(['api']);
      if (state.activeView === 'player') {
        createPlayer(state.pendingAutoStart);
      } else {
        setStatus(navigator.onLine ? 'ready' : 'offline', navigator.onLine ? 'Ready' : 'Offline');
      }
    };

    const script = document.createElement('script');
    script.id = API_SCRIPT_ID;
    script.src = YOUTUBE_API_URL;
    script.async = true;

    script.onerror = () => {
      state.isApiLoading = false;
      clearTimeout(state.apiLoadTimer);
      state.apiLoadTimer = null;
      handleApiLoadFailure(
        'Failed to load the YouTube IFrame Player API. Check your internet connection or browser extensions and click Retry.'
      );
    };

    state.apiLoadTimer = setTimeout(() => {
      if (!window.YT || typeof window.YT.Player !== 'function') {
        state.isApiLoading = false;
        handleApiLoadFailure(
          'YouTube took too long to respond. Check your internet connection and click Retry.'
        );
      }
    }, API_LOAD_TIMEOUT_MS);

    document.head.appendChild(script);
  }

  function handleApiLoadFailure(message) {
    state.pendingAutoStart = false;
    setControlsEnabled(false);
    setStatus(navigator.onLine ? 'error' : 'offline', navigator.onLine ? 'API error' : 'Offline');
    elements.trackTitle.textContent = 'YouTube player unavailable';
    elements.trackAuthor.textContent = 'Unable to load the YouTube API';
    showPlaceholder('Could not load YouTube player', message);
    showNotice(message, { tone: 'error', kind: 'api', showRetry: true });
  }

  function createPlayer(autoStart = false) {
    if (state.player) {
      return;
    }

    if (!state.playlistId) {
      return;
    }

    if (!window.YT || typeof window.YT.Player !== 'function') {
      handleApiLoadFailure('The YouTube player API is not ready yet. Please click Retry.');
      return;
    }

    // Keep the player container completely unobstructed for YouTube policy compliance.
    hidePlaceholder();
    setStatus('loading', 'Initializing');

    const playerVars = {
      listType: 'playlist',
      list: state.playlistId,
      autoplay: autoStart ? 1 : 0,
      controls: 1,
      enablejsapi: 1,
      playsinline: 1,
      rel: 0,
      fs: 1,
      iv_load_policy: 3,
    };

    if (window.location.origin && window.location.origin !== 'null') {
      playerVars.origin = window.location.origin;
    }

    clearTimeout(state.readyTimer);
    state.readyTimer = setTimeout(() => {
      if (!state.isPlayerReady) {
        state.isFatalError = true;
        setStatus('error', 'Init failed');
        setControlsEnabled(false);
        showNotice(
          'The YouTube player did not finish initializing. Verify your connection and playlist ID, then click Retry.',
          { tone: 'error', kind: 'player', showRetry: true }
        );
      }
    }, PLAYER_READY_TIMEOUT_MS);

    try {
      state.player = new window.YT.Player('ytPlayerMount', {
        width: '100%',
        height: '100%',
        playerVars,
        events: {
          onReady: onPlayerReady,
          onStateChange: onPlayerStateChange,
          onError: onPlayerError,
        },
      });
    } catch {
      clearTimeout(state.readyTimer);
      state.isFatalError = true;
      setStatus('error', 'Init failed');
      setControlsEnabled(false);
      showPlaceholder(
        'Player failed to start',
        'Could not initialize the embedded YouTube player. Click Retry to try again.'
      );
      showNotice(
        'Could not initialize the YouTube player. Please click Retry.',
        { tone: 'error', kind: 'player', showRetry: true }
      );
    }
  }

  function onPlayerReady() {
    clearTimeout(state.readyTimer);
    state.readyTimer = null;
    state.isPlayerReady = true;
    state.isFatalError = false;
    state.consecutiveErrors = 0;

    try {
      state.player.setVolume(state.lastVolume);
    } catch {
      // Ignore if player rejects volume before first interaction.
    }

    setControlsEnabled(true);
    updateVolumeUI(state.lastVolume, false);
    setPlayPauseIcon(false);
    setStatus(navigator.onLine ? 'ready' : 'offline', navigator.onLine ? 'Ready' : 'Offline');

    clearNoticeIf(['api', 'player', 'track']);
    updateTrackInfo();
    updateProgressUI(0);
    scheduleMetadataRefresh();

    if (state.pendingAutoStart && state.activeView === 'player') {
      state.pendingAutoStart = false;
      startPlaybackFromUserAction();
    }
  }

  function onPlayerStateChange(event) {
    if (!window.YT || !window.YT.PlayerState) {
      return;
    }

    const PlayerState = window.YT.PlayerState;
    const currentState = event.data;

    if (currentState === PlayerState.PLAYING || currentState === PlayerState.BUFFERING) {
      clearTimeout(state.autoplayTimer);
      state.autoplayTimer = null;
    }

    switch (currentState) {
      case PlayerState.PLAYING:
        state.isStopped = false;
        state.isEnded = false;
        state.consecutiveErrors = 0;
        clearNoticeIf(['autoplay', 'end', 'track', 'player']);
        setPlayPauseIcon(true);
        setStatus('playing', 'Playing');
        updateTrackInfo();
        startProgressTimer();
        scheduleMetadataRefresh();
        break;

      case PlayerState.PAUSED:
        stopProgressTimer();
        setPlayPauseIcon(false);
        setStatus(state.isStopped ? 'stopped' : 'paused', state.isStopped ? 'Stopped' : 'Paused');
        updateTrackInfo();
        updateProgressUI(state.isStopped ? 0 : undefined);
        break;

      case PlayerState.BUFFERING:
        setStatus('buffering', 'Buffering');
        updateTrackInfo();
        break;

      case PlayerState.CUED:
        stopProgressTimer();
        setPlayPauseIcon(false);
        setStatus(state.isStopped ? 'stopped' : 'ready', state.isStopped ? 'Stopped' : 'Ready');
        updateTrackInfo();
        updateProgressUI(state.isStopped ? 0 : undefined);
        break;

      case PlayerState.ENDED: {
        stopProgressTimer();
        setPlayPauseIcon(false);
        const playlist = safeGetPlaylist();
        const index = safeGetPlaylistIndex();
        const atLastTrack = playlist.length > 0 && index >= playlist.length - 1;

        if (atLastTrack) {
          state.isEnded = true;
          setStatus('ended', 'Ended');
          const duration = safeGetDuration();
          updateProgressUI(duration > 0 ? duration : undefined);
          showNotice(
            'End of playlist reached. Press Play to start from the beginning or Previous to go back.',
            { tone: 'info', kind: 'end', showRetry: false }
          );
        } else {
          setStatus('loading', 'Next track...');
        }
        break;
      }

      case PlayerState.UNSTARTED:
      default:
        stopProgressTimer();
        setPlayPauseIcon(false);
        setStatus(state.isStopped ? 'stopped' : 'ready', state.isStopped ? 'Stopped' : 'Ready');
        updateTrackInfo();
        updateProgressUI(state.isStopped ? 0 : undefined);
        break;
    }
  }

  function handleSkipAfterError() {
    if (!state.player || !state.isPlayerReady || state.isFatalError || state.isStopped) {
      return;
    }

    const playlist = safeGetPlaylist();
    const index = safeGetPlaylistIndex();

    if (playlist.length > 0 && index >= playlist.length - 1) {
      state.isEnded = true;
      setPlayPauseIcon(false);
      setStatus('ended', 'Ended');
      showNotice(
        'The last song in this playlist is unavailable. Press Play to restart or Previous to go back.',
        { tone: 'warning', kind: 'end', showRetry: false }
      );
      return;
    }

    try {
      state.player.nextVideo();
      scheduleMetadataRefresh();
    } catch {
      setStatus('error', 'Error');
      showNotice('Could not skip to the next track. Please click Next or Retry.', {
        tone: 'error',
        kind: 'player',
        showRetry: true,
      });
    }
  }

  function onPlayerError(event) {
    const code = event ? event.data : -1;
    clearTimeout(state.autoplayTimer);
    clearTimeout(state.errorSkipTimer);
    stopProgressTimer();
    setPlayPauseIcon(false);

    if (code === 2) {
      state.isFatalError = true;
      setStatus('error', 'Invalid ID');
      showNotice(
        'The configured YouTube playlist ID appears invalid. Verify YOUTUBE_PLAYLIST_ID in .env and restart the server.',
        { tone: 'error', kind: 'config', showRetry: true }
      );
      return;
    }

    if (code === 5 || code === 100 || code === 101 || code === 150 || code === 153) {
      state.consecutiveErrors += 1;
      const playlist = safeGetPlaylist();
      const maxAttempts = playlist.length > 0 ? playlist.length : 5;

      const reason =
        code === 100
          ? 'This song was removed or is private.'
          : code === 101 || code === 150 || code === 153
            ? 'This song cannot be played in an embedded player or is restricted in your region.'
            : 'This song encountered a playback error.';

      if (state.consecutiveErrors >= maxAttempts) {
        state.isFatalError = true;
        setStatus('error', 'Unavailable');
        showNotice(
          `${reason} No playable songs were found in this playlist. Check that the playlist is public and allows embedding.`,
          { tone: 'error', kind: 'player', showRetry: true }
        );
        return;
      }

      setStatus('buffering', 'Skipping...');
      showNotice(`${reason} Skipping to the next song...`, {
        tone: 'warning',
        kind: 'track',
        showRetry: false,
      });

      state.errorSkipTimer = setTimeout(handleSkipAfterError, ERROR_SKIP_DELAY_MS);
      return;
    }

    setStatus('error', 'Error');
    showNotice(
      'Playback encountered an unexpected error. Try another track or click Retry.',
      { tone: 'error', kind: 'player', showRetry: true }
    );
  }

  function startPlaybackFromUserAction() {
    clearTimeout(state.errorSkipTimer);
    clearTimeout(state.autoplayTimer);

    try {
      if (state.isEnded) {
        state.isEnded = false;
        state.isStopped = false;
        state.consecutiveErrors = 0;
        clearNoticeIf(['end', 'autoplay']);
        if (safeGetPlaylist().length > 0) {
          state.player.playVideoAt(0);
        } else {
          state.player.seekTo(0, true);
          state.player.playVideo();
        }
      } else {
        const wasStopped = state.isStopped;
        state.isStopped = false;
        clearNoticeIf(['end', 'autoplay']);
        if (wasStopped) {
          state.player.seekTo(0, true);
        }
        state.player.playVideo();
      }
    } catch {
      showNotice('Could not start playback. Please click Play inside the YouTube player.', {
        tone: 'warning',
        kind: 'autoplay',
        showRetry: false,
      });
      return;
    }

    // Warn gently if browser autoplay policies prevented playback from starting.
    state.autoplayTimer = setTimeout(() => {
      if (!window.YT || !state.isPlayerReady) {
        return;
      }
      const nextState = safeGetPlayerState();
      const started =
        nextState === window.YT.PlayerState.PLAYING ||
        nextState === window.YT.PlayerState.BUFFERING;

      if (
        !started &&
        !state.isStopped &&
        !state.isFatalError &&
        state.activeView === 'player' &&
        navigator.onLine
      ) {
        showNotice(
          'Playback may be blocked by your browser. Click Play again or press Play directly inside the YouTube player.',
          { tone: 'info', kind: 'autoplay', showRetry: false }
        );
      }
    }, AUTOPLAY_CHECK_MS);
  }

  function handlePlayPause() {
    if (!state.isPlayerReady || !state.player) {
      return;
    }

    if (state.isFatalError) {
      handleRetry();
      return;
    }

    const playerState = safeGetPlayerState();
    const isPlaying = window.YT && playerState === window.YT.PlayerState.PLAYING;

    if (isPlaying) {
      clearTimeout(state.errorSkipTimer);
      clearTimeout(state.autoplayTimer);
      state.player.pauseVideo();
      return;
    }

    startPlaybackFromUserAction();
  }

  function handleStop() {
    if (!state.isPlayerReady || !state.player) {
      return;
    }

    clearTimeout(state.errorSkipTimer);
    clearTimeout(state.autoplayTimer);
    stopProgressTimer();

    const index = safeGetPlaylistIndex();
    if (index >= 0) {
      state.currentPlaylistIndex = index;
    }

    state.isStopped = true;
    state.isEnded = false;
    clearNoticeIf(['autoplay', 'end', 'track']);

    try {
      state.player.stopVideo();
    } catch {
      // Fallback safely if YouTube rejects stopVideo in the current state.
    }

    setPlayPauseIcon(false);
    setStatus('stopped', 'Stopped');
    updateProgressUI(0);
    updateTrackInfo();
  }

  function handleNext() {
    if (!state.isPlayerReady || !state.player) {
      return;
    }

    clearTimeout(state.errorSkipTimer);
    clearTimeout(state.autoplayTimer);

    const playlist = safeGetPlaylist();
    const index = safeGetPlaylistIndex();

    if (playlist.length > 0 && index >= playlist.length - 1) {
      state.isEnded = true;
      showNotice(
        'You have reached the end of the playlist. Press Play to restart or Previous to go back.',
        { tone: 'info', kind: 'end', showRetry: false }
      );
      return;
    }

    state.isStopped = false;
    state.isEnded = false;
    clearNoticeIf(['end', 'autoplay', 'track']);

    try {
      state.player.nextVideo();
      scheduleMetadataRefresh();
    } catch {
      showNotice('Unable to skip to the next song right now.', {
        tone: 'warning',
        kind: 'track',
        showRetry: false,
      });
    }
  }

  function handlePrevious() {
    if (!state.isPlayerReady || !state.player) {
      return;
    }

    clearTimeout(state.errorSkipTimer);
    clearTimeout(state.autoplayTimer);

    const playlist = safeGetPlaylist();
    const index = safeGetPlaylistIndex();
    const current = safeGetCurrentTime();

    state.isStopped = false;
    state.isEnded = false;
    clearNoticeIf(['end', 'autoplay', 'track']);

    try {
      if (playlist.length > 0 && index === 0) {
        state.player.seekTo(0, true);
        if (current <= 3) {
          showNotice('Already at the first song in the playlist.', {
            tone: 'info',
            kind: 'end',
            showRetry: false,
          });
        }
        state.player.playVideo();
        updateProgressUI(0);
      } else {
        state.player.previousVideo();
        scheduleMetadataRefresh();
      }
    } catch {
      showNotice('Unable to go to the previous song right now.', {
        tone: 'warning',
        kind: 'track',
        showRetry: false,
      });
    }
  }

  function seekBy(deltaSeconds) {
    if (!state.isPlayerReady || !state.player) {
      return;
    }

    const current = safeGetCurrentTime();
    const duration = safeGetDuration();
    let target = Math.max(0, current + deltaSeconds);

    if (duration > 0) {
      target = Math.min(duration, target);
    }

    state.isStopped = false;
    state.isEnded = false;

    try {
      state.player.seekTo(target, true);
      updateProgressUI(target);
    } catch {
      // Ignore if seeking is unavailable before media metadata loads.
    }
  }

  function handleProgressInput() {
    const duration = safeGetDuration();
    if (duration <= 0) {
      return;
    }
    state.isSeeking = true;
    const target = Number(elements.progressSlider.value);
    setSliderFill(elements.progressSlider, (target / duration) * 100);
    elements.currentTime.textContent = formatTime(target);
  }

  function handleProgressCommit() {
    if (!state.isPlayerReady || !state.player) {
      state.isSeeking = false;
      return;
    }

    const duration = safeGetDuration();
    if (duration <= 0) {
      state.isSeeking = false;
      return;
    }

    const target = Math.min(duration, Math.max(0, Number(elements.progressSlider.value) || 0));
    state.isSeeking = false;
    state.isStopped = false;
    state.isEnded = false;

    try {
      state.player.seekTo(target, true);
    } catch {
      // Ignore if player cannot seek right now.
    }

    updateProgressUI(target);
  }

  function handleVolumeInput() {
    const value = Math.min(100, Math.max(0, Number(elements.volumeSlider.value) || 0));

    if (value > 0) {
      state.lastVolume = value;
    }

    if (state.isPlayerReady && state.player) {
      try {
        state.player.setVolume(value);
        if (value === 0) {
          state.player.mute();
        } else if (typeof state.player.isMuted === 'function' && state.player.isMuted()) {
          state.player.unMute();
        }
      } catch {
        // Ignore transient player API errors.
      }
    }

    updateVolumeUI(value, value === 0);
  }

  function handleMuteToggle() {
    if (!state.isPlayerReady || !state.player) {
      return;
    }

    let isMuted = false;
    try {
      isMuted = typeof state.player.isMuted === 'function' ? state.player.isMuted() : false;
    } catch {
      isMuted = Number(elements.volumeSlider.value) === 0;
    }

    const sliderIsZero = Number(elements.volumeSlider.value) === 0;

    if (isMuted || sliderIsZero) {
      const restoreVolume = state.lastVolume > 0 ? state.lastVolume : DEFAULT_VOLUME;
      try {
        state.player.unMute();
        state.player.setVolume(restoreVolume);
      } catch {
        // Ignore transient errors.
      }
      updateVolumeUI(restoreVolume, false);
    } else {
      const currentVal = Number(elements.volumeSlider.value);
      if (currentVal > 0) {
        state.lastVolume = currentVal;
      }
      try {
        state.player.mute();
      } catch {
        // Ignore transient errors.
      }
      updateVolumeUI(state.lastVolume, true);
    }
  }

  function handleKeydown(event) {
    const target = event.target;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'BUTTON' ||
        target.tagName === 'A' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      state.activeView !== 'player' ||
      !state.isPlayerReady
    ) {
      return;
    }

    switch (event.key) {
      case ' ':
        event.preventDefault();
        handlePlayPause();
        break;
      case 'ArrowRight':
        event.preventDefault();
        seekBy(SEEK_STEP_SECONDS);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        seekBy(-SEEK_STEP_SECONDS);
        break;
      case 'm':
      case 'M':
        event.preventDefault();
        handleMuteToggle();
        break;
      case 'n':
      case 'N':
        event.preventDefault();
        handleNext();
        break;
      case 'p':
      case 'P':
        event.preventDefault();
        handlePrevious();
        break;
      default:
        break;
    }
  }

  function handleOffline() {
    setStatus('offline', 'Offline');
    showNotice(
      'Your internet connection appears to be lost. Playback will resume once you are back online.',
      { tone: 'error', kind: 'offline', showRetry: true }
    );
  }

  function handleOnline() {
    clearNoticeIf(['offline']);
    if (state.isPlayerReady && !state.isFatalError) {
      const pState = safeGetPlayerState();
      if (window.YT && pState === window.YT.PlayerState.PLAYING) {
        setStatus('playing', 'Playing');
      } else if (state.isStopped) {
        setStatus('stopped', 'Stopped');
      } else {
        setStatus('ready', 'Ready');
      }
      return;
    }

    if (!state.playlistId || state.isFatalError || (!state.player && !state.isApiLoading)) {
      initialize(state.activeView === 'player');
    }
  }

  async function handleRetry() {
    clearTimers();
    const shouldAutoStart = state.activeView === 'player';
    state.isFatalError = false;
    state.isApiLoading = false;
    state.isStopped = false;
    state.isEnded = false;
    state.consecutiveErrors = 0;
    state.loadedPlaylistId = null;
    state.pendingAutoStart = shouldAutoStart;

    destroyPlayerInstance();
    setControlsEnabled(false);
    setPlayPauseIcon(false);
    hideNotice();
    await initialize(shouldAutoStart);
  }

  function bindEvents() {
    elements.backToHomeBtn.addEventListener('click', showHomeView);

    elements.playPauseBtn.addEventListener('click', handlePlayPause);
    elements.stopBtn.addEventListener('click', handleStop);
    elements.nextBtn.addEventListener('click', handleNext);
    elements.prevBtn.addEventListener('click', handlePrevious);
    elements.forward10Btn.addEventListener('click', () => seekBy(SEEK_STEP_SECONDS));
    elements.back10Btn.addEventListener('click', () => seekBy(-SEEK_STEP_SECONDS));

    elements.progressSlider.addEventListener('input', handleProgressInput);
    elements.progressSlider.addEventListener('change', handleProgressCommit);
    elements.progressSlider.addEventListener('blur', () => {
      state.isSeeking = false;
    });

    elements.volumeSlider.addEventListener('input', handleVolumeInput);
    elements.muteBtn.addEventListener('click', handleMuteToggle);

    elements.retryBtn.addEventListener('click', handleRetry);

    elements.trackThumbnail.addEventListener('error', () => {
      elements.trackThumbnail.hidden = true;
      elements.trackThumbFallback.hidden = false;
    });

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('keydown', handleKeydown);
  }

  async function initialize(openAndPlay = false) {
    const playlists = await fetchPlaylists();
    if (!playlists) {
      return;
    }

    state.playlists = playlists;
    renderHomePlaylists();

    if (playlists.length === 0) {
      state.playlistId = null;
      state.loadedPlaylistId = null;
      setStatus('ready', 'Empty');
      return;
    }

    const existingSelection = playlists.find((item) => item.playlistId === state.playlistId);
    const activePlaylist = existingSelection || playlists[0];
    setSelectedPlaylist(activePlaylist);
    setHomePlayLabel();

    if (!navigator.onLine) {
      setStatus('offline', 'Offline');
      showPlaceholder(
        'You are offline',
        'Reconnect to the internet to load your YouTube playlist.'
      );
      showNotice(
        'No internet connection detected. Connect to the internet and click Retry.',
        { tone: 'error', kind: 'offline', showRetry: true }
      );
      return;
    }

    if (openAndPlay) {
      state.loadedPlaylistId = activePlaylist.playlistId;
      state.pendingAutoStart = true;
      loadYouTubeApi(true);
    } else {
      setStatus('ready', 'Ready');
      // Preload the official IFrame API in the background without mounting a hidden iframe.
      loadYouTubeApi(false);
    }
  }

  // Initial setup
  updateVolumeUI(DEFAULT_VOLUME, false);
  setSliderFill(elements.progressSlider, 0);
  setControlsEnabled(false);
  bindEvents();
  initialize();
})();
