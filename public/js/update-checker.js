/**
 * FolioScan In-App Update Checker
 * Reads `/app_config/update` from Cloud Firestore REST API (project: folio-scan-9f6b0).
 * Fails silently when offline or before Firestore rules/data are configured.
 */
(function (global) {
  'use strict';

  const PROJECT_ID = 'folio-scan-9f6b0';
  const DOC_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/app_config/update`;

  // Current installed app version (keep in sync with android/app/build.gradle)
  const CURRENT_VERSION = '1.2.7';
  const CURRENT_VERSION_CODE = 12;

  function readField(fields, key) {
    const f = fields && fields[key];
    if (!f) return undefined;
    if ('stringValue' in f) return f.stringValue;
    if ('booleanValue' in f) return Boolean(f.booleanValue);
    if ('integerValue' in f) return Number(f.integerValue);
    if ('doubleValue' in f) return Number(f.doubleValue);
    return undefined;
  }

  function isNewerVersion(remoteCode, remoteVersion) {
    if (typeof remoteCode === 'number' && Number.isFinite(remoteCode)) {
      return remoteCode > CURRENT_VERSION_CODE;
    }
    if (typeof remoteVersion === 'string' && remoteVersion.trim()) {
      const a = remoteVersion.trim().split('.').map((n) => parseInt(n, 10) || 0);
      const b = CURRENT_VERSION.split('.').map((n) => parseInt(n, 10) || 0);
      const len = Math.max(a.length, b.length);
      for (let i = 0; i < len; i++) {
        const av = a[i] || 0;
        const bv = b[i] || 0;
        if (av !== bv) return av > bv;
      }
    }
    return false;
  }

  async function fetchUpdateDoc() {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const bustUrl = `${DOC_URL}?t=${Date.now()}`;
      const res = await fetch(bustUrl, {
        method: 'GET',
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
      });
      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}` };
      }
      const json = await res.json();
      const fields = json && json.fields;
      if (!fields) {
        return { ok: false, error: 'Missing update fields' };
      }

      const latestVersion = readField(fields, 'latest_version') || '';
      const latestCode = readField(fields, 'latest_version_code');
      const updateMessage = readField(fields, 'update_message') || 'A new version of FolioScan is ready to install.';
      const downloadUrl = readField(fields, 'download_url') || 'https://github.com/thebrokenenglishguy-dotcom/folio-scan/releases/tag/latest';
      const forceUpdate = Boolean(readField(fields, 'force_update'));

      let safeUrl = 'https://github.com/thebrokenenglishguy-dotcom/folio-scan/releases/tag/latest';
      try {
        const parsed = new URL(downloadUrl);
        if (parsed.protocol === 'https:') safeUrl = parsed.toString();
      } catch (_) {}

      return {
        ok: true,
        updateAvailable: isNewerVersion(latestCode, latestVersion),
        info: {
          currentVersion: CURRENT_VERSION,
          latestVersion: latestVersion || `v${latestCode}`,
          latestCode,
          updateMessage,
          downloadUrl: safeUrl,
          forceUpdate
        }
      };
    } catch (err) {
      return { ok: false, error: (err && err.name === 'AbortError') ? 'Timeout' : 'Network error' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function checkForUpdate() {
    const result = await fetchUpdateDoc();
    if (result.ok && result.updateAvailable) {
      return result.info;
    }
    return null;
  }

  function renderUpdateModal(info) {
    const modal = document.getElementById('modal-update');
    if (!modal || !info) return;

    const verEl = document.getElementById('update-version-badge');
    const msgEl = document.getElementById('update-message');
    const laterBtn = document.getElementById('btn-update-later');
    const downloadBtn = document.getElementById('btn-update-now');

    if (verEl) verEl.textContent = `v${info.currentVersion} → v${String(info.latestVersion).replace(/^v/i, '')}`;
    if (msgEl) msgEl.textContent = info.updateMessage;
    if (laterBtn) {
      laterBtn.classList.toggle('hidden', info.forceUpdate);
      laterBtn.onclick = () => modal.classList.add('hidden');
    }
    if (downloadBtn) {
      downloadBtn.onclick = () => {
        if (window.AndroidBridge && window.AndroidBridge.openExternalUrl) {
          window.AndroidBridge.openExternalUrl(info.downloadUrl);
        } else {
          window.open(info.downloadUrl, '_blank', 'noopener,noreferrer');
        }
      };
    }

    modal.dataset.force = info.forceUpdate ? 'true' : 'false';
    modal.classList.remove('hidden');
  }

  global.UpdateChecker = {
    CURRENT_VERSION,
    CURRENT_VERSION_CODE,
    fetchUpdateDoc,
    checkForUpdate,
    renderUpdateModal
  };
})(window);
