(() => {
  'use strict';

  const API_URL = '/api/playlists';
  const CONFIRM_RESET_MS = 4000;

  const elements = {
    notice: document.getElementById('adminNotice'),
    noticeMessage: document.getElementById('adminNoticeMessage'),
    formHeading: document.getElementById('formHeading'),
    form: document.getElementById('playlistForm'),
    nameInput: document.getElementById('playlistNameInput'),
    linkInput: document.getElementById('playlistLinkInput'),
    submitBtn: document.getElementById('submitBtn'),
    submitBtnLabel: document.getElementById('submitBtnLabel'),
    cancelEditBtn: document.getElementById('cancelEditBtn'),
    playlistCount: document.getElementById('playlistCount'),
    emptyState: document.getElementById('emptyState'),
    playlistList: document.getElementById('playlistList'),
  };

  const state = {
    playlists: [],
    editingId: null,
    isSubmitting: false,
    confirmDeleteId: null,
    confirmTimer: null,
  };

  function showNotice(message, tone = 'info') {
    elements.notice.dataset.tone = tone;
    elements.noticeMessage.textContent = message;
    elements.notice.hidden = false;
  }

  function hideNotice() {
    elements.notice.hidden = true;
    elements.noticeMessage.textContent = '';
  }

  function clearConfirmDelete() {
    clearTimeout(state.confirmTimer);
    state.confirmTimer = null;
    state.confirmDeleteId = null;
  }

  function setEditing(playlist) {
    if (!playlist) {
      state.editingId = null;
      elements.formHeading.textContent = 'Add Playlist';
      elements.submitBtnLabel.textContent = 'Add Playlist';
      elements.cancelEditBtn.hidden = true;
      elements.form.reset();
      return;
    }

    state.editingId = playlist.id;
    elements.formHeading.textContent = 'Edit Playlist';
    elements.submitBtnLabel.textContent = 'Save Changes';
    elements.cancelEditBtn.hidden = false;
    elements.nameInput.value = playlist.name;
    elements.linkInput.value = playlist.url;
    elements.nameInput.focus();
    elements.form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function setSubmitting(busy) {
    state.isSubmitting = busy;
    elements.submitBtn.disabled = busy;
    elements.cancelEditBtn.disabled = busy;
    if (busy) {
      elements.submitBtnLabel.textContent = state.editingId ? 'Saving...' : 'Adding...';
    } else {
      elements.submitBtnLabel.textContent = state.editingId ? 'Save Changes' : 'Add Playlist';
    }
  }

  function createFallbackSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M9 18V5l12-2v13');
    const c1 = document.createElementNS(svgNS, 'circle');
    c1.setAttribute('cx', '6');
    c1.setAttribute('cy', '18');
    c1.setAttribute('r', '3');
    const c2 = document.createElementNS(svgNS, 'circle');
    c2.setAttribute('cx', '18');
    c2.setAttribute('cy', '16');
    c2.setAttribute('r', '3');

    svg.append(path, c1, c2);
    return svg;
  }

  function renderPlaylists() {
    const count = state.playlists.length;
    elements.playlistCount.textContent = `${count} ${count === 1 ? 'playlist' : 'playlists'}`;
    elements.emptyState.hidden = count > 0;
    elements.playlistList.textContent = '';

    for (const playlist of state.playlists) {
      const li = document.createElement('li');
      li.className = 'admin-playlist-item';

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'admin-item-thumb-wrap';
      if (playlist.thumbnail) {
        const img = document.createElement('img');
        img.className = 'admin-item-thumb';
        img.src = playlist.thumbnail;
        img.alt = '';
        img.loading = 'lazy';
        img.addEventListener('error', () => {
          thumbWrap.textContent = '';
          thumbWrap.appendChild(createFallbackSvg());
        });
        thumbWrap.appendChild(img);
      } else {
        thumbWrap.appendChild(createFallbackSvg());
      }

      const meta = document.createElement('div');
      meta.className = 'admin-item-meta';

      const nameEl = document.createElement('p');
      nameEl.className = 'admin-item-name';
      nameEl.textContent = playlist.name;
      nameEl.title = playlist.name;

      const subEl = document.createElement('p');
      subEl.className = 'admin-item-sub';
      subEl.textContent = playlist.author
        ? `by ${playlist.author} \u00B7 ID: ${playlist.playlistId}`
        : `ID: ${playlist.playlistId}`;

      const linkEl = document.createElement('a');
      linkEl.className = 'admin-item-link';
      linkEl.href = playlist.url;
      linkEl.target = '_blank';
      linkEl.rel = 'noopener noreferrer';
      linkEl.textContent = 'Open on YouTube';

      meta.append(nameEl, subEl, linkEl);

      const actions = document.createElement('div');
      actions.className = 'admin-item-actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'item-btn';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => {
        hideNotice();
        clearConfirmDelete();
        renderPlaylists();
        setEditing(playlist);
      });

      const isConfirming = state.confirmDeleteId === playlist.id;
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = `item-btn item-btn-danger${isConfirming ? ' item-btn-confirm' : ''}`;
      deleteBtn.textContent = isConfirming ? 'Confirm?' : 'Delete';
      deleteBtn.addEventListener('click', () => handleDeleteClick(playlist));

      actions.append(editBtn, deleteBtn);
      li.append(thumbWrap, meta, actions);
      elements.playlistList.appendChild(li);
    }
  }

  async function fetchPlaylists() {
    try {
      const response = await fetch(API_URL, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.playlists)) {
        throw new Error((data && data.error) || 'Failed to load playlists.');
      }
      state.playlists = data.playlists;
      renderPlaylists();
    } catch (err) {
      showNotice(err.message || 'Could not load playlists from the server.', 'error');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (state.isSubmitting) {
      return;
    }

    const name = elements.nameInput.value.trim();
    const playlistLink = elements.linkInput.value.trim();

    if (!name) {
      showNotice('Please enter a playlist name.', 'warning');
      elements.nameInput.focus();
      return;
    }

    if (!playlistLink) {
      showNotice('Please paste a YouTube playlist link or ID.', 'warning');
      elements.linkInput.focus();
      return;
    }

    hideNotice();
    setSubmitting(true);

    const isEdit = Boolean(state.editingId);
    const endpoint = isEdit ? `${API_URL}/${encodeURIComponent(state.editingId)}` : API_URL;
    const method = isEdit ? 'PUT' : 'POST';

    try {
      const response = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, playlistLink }),
      });
      const data = await response.json();

      if (!response.ok) {
        showNotice((data && data.error) || 'Could not save playlist.', 'error');
        return;
      }

      if (isEdit) {
        state.playlists = state.playlists.map((item) =>
          item.id === data.playlist.id ? data.playlist : item
        );
        setEditing(null);
        showNotice(`Updated "${data.playlist.name}".`, 'success');
      } else {
        state.playlists = [data.playlist, ...state.playlists];
        elements.form.reset();
        showNotice(
          `Added "${data.playlist.name}". It is now live on the Home page.`,
          'success'
        );
      }

      renderPlaylists();
    } catch {
      showNotice('Network error while saving playlist. Make sure the server is running.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteClick(playlist) {
    if (state.confirmDeleteId !== playlist.id) {
      clearConfirmDelete();
      state.confirmDeleteId = playlist.id;
      renderPlaylists();
      state.confirmTimer = setTimeout(() => {
        clearConfirmDelete();
        renderPlaylists();
      }, CONFIRM_RESET_MS);
      return;
    }

    clearConfirmDelete();

    try {
      const response = await fetch(`${API_URL}/${encodeURIComponent(playlist.id)}`, {
        method: 'DELETE',
      });
      const data = await response.json();

      if (!response.ok) {
        showNotice((data && data.error) || 'Could not delete playlist.', 'error');
        return;
      }

      state.playlists = state.playlists.filter((item) => item.id !== playlist.id);
      if (state.editingId === playlist.id) {
        setEditing(null);
      }
      renderPlaylists();
      showNotice(`Deleted "${playlist.name}".`, 'success');
    } catch {
      showNotice('Network error while deleting playlist.', 'error');
    }
  }

  elements.form.addEventListener('submit', handleSubmit);
  elements.cancelEditBtn.addEventListener('click', () => {
    hideNotice();
    setEditing(null);
  });

  fetchPlaylists();
})();
