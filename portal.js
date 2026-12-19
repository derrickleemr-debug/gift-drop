// One small API over the CrazyGames HTML5 SDK v3, the Poki HTML5 SDK v2, Playgama Bridge v2,
// or nothing (local play).
// build.mjs injects exactly one portal SDK <script> into index.html; without one the game runs "local".
window.Portal = (() => {
  let kind = 'local';
  let cg = null;      // window.CrazyGames.SDK
  let poki = null;    // window.PokiSDK
  let pg = null;      // window.bridge (Playgama)
  let playing = false;
  let adBusy = false;
  const store = {};   // Playgama: saves are read once at init, then served from here

  // Playgama ads: while one is open the game is paused and muted (onAdStart/onAdEnd).
  // Bridge's separate pause signal (tab hidden, or an ad merely loading) goes to onPause instead:
  // it must not block the menus, or a preloading ad could lock the "watch ad" button.
  const holds = new Set();
  function hold(reason, on) {
    const before = holds.size;
    if (on) holds.add(reason); else holds.delete(reason);
    if (!before && holds.size) api.onAdStart();
    else if (before && !holds.size) api.onAdEnd();
  }

  // Playgama ad that always settles. Resolves 'rewarded', 'closed' or 'failed'.
  // If the ad has not opened after waitMs, the game stops waiting (the ad may still show later;
  // the state listener in init() pauses the game for it then).
  let pgWait = null;  // { resolve, rewarded, opened }
  function pgAd(show, waitMs) {
    return new Promise(res => {
      const w = { rewarded: false, opened: false };
      const watchdog = setTimeout(() => { if (!w.opened) done('failed'); }, waitMs);
      function done(r) { if (pgWait !== w) return; pgWait = null; clearTimeout(watchdog); res(r); }
      w.resolve = done;
      pgWait = w;
      try { show(); } catch (e) { done('failed'); }
    });
  }
  function note(t) { api.trace.push(((Date.now() / 1000 % 1000) | 0) + ' ' + t); if (api.trace.length > 10) api.trace.shift(); }
  function pgAdState(state) {
    note('ad:' + state);
    if (state === 'opened') hold('ad', true);
    if (state === 'closed' || state === 'failed') hold('ad', false);
    const w = pgWait;
    if (!w) return;
    if (state === 'opened') w.opened = true;
    if (state === 'rewarded') w.rewarded = true;
    if (state === 'closed' || state === 'failed') w.resolve(w.rewarded ? 'rewarded' : state);
  }

  // CrazyGames ad request that always settles: if the ad never starts (ads disabled, e.g. in a
  // Basic launch) give up (3 s midgame, 6 s rewarded), so the game never waits forever.
  // A request that gets no answer at all means ads are off for this session: api.adsOff.
  // Resolves 'ok', 'error' (no fill / blocked) or 'off'.
  function cgAd(type, waitMs) {
    return new Promise(res => {
      let started = false, settled = false;
      const end = r => { if (settled) return; settled = true; clearTimeout(watchdog); api.onAdEnd(); res(r); };
      const watchdog = setTimeout(() => { if (!started) { api.adsOff = true; end('off'); } }, waitMs);
      try {
        cg.ad.requestAd(type, {
          adStarted: () => { started = true; api.onAdStart(); },
          adFinished: () => end('ok'),
          adError: () => end('error'),
        });
      } catch (e) { end('error'); }
    });
  }

  const api = {
    onAdStart: () => {},
    onAdEnd: () => {},
    onMuteChange: () => {},
    onPause: () => {},  // Playgama only: freeze gameplay and sound, keep menus usable
    platformPaused: false,
    trace: [],   // last few platform events, shown on screen only in debug builds
    portalMuted: false,
    adsOff: false,      // true once the portal showed it serves no ads this session
    get kind() { return kind; },

    // saveKeys: every key the game reads with getItem (Playgama storage is async, so it is preloaded).
    async init(saveKeys = []) {
      try {
        if (window.bridge && typeof window.bridge.initialize === 'function') {
          pg = window.bridge;
          await pg.initialize();
          kind = 'playgama';
          const E = pg.EVENT_NAME;
          api.portalMuted = !pg.platform.isAudioEnabled;
          pg.platform.on(E.AUDIO_STATE_CHANGED, on => { note('audio:' + on); api.portalMuted = !on; api.onMuteChange(); });
          pg.platform.on(E.PAUSE_STATE_CHANGED, paused => { note('pause:' + paused); api.platformPaused = !!paused; api.onPause(api.platformPaused); });
          pg.advertisement.on(E.INTERSTITIAL_STATE_CHANGED, pgAdState);
          pg.advertisement.on(E.REWARDED_STATE_CHANGED, pgAdState);
          api.adsOff = !pg.advertisement.isRewardedSupported;
          if (saveKeys.length) {
            try {
              const vals = await pg.storage.get(saveKeys);
              saveKeys.forEach((k, i) => {
                const v = vals ? vals[i] : null;
                store[k] = v == null ? null : typeof v === 'string' ? v : JSON.stringify(v);
              });
            } catch (e) { console.warn('[portal] storage read failed', e); }
          }
          return kind;
        }
        if (window.CrazyGames && window.CrazyGames.SDK) {
          cg = window.CrazyGames.SDK;
          await cg.init();
          if (cg.environment !== 'disabled') {
            kind = 'crazygames';
            cg.game.loadingStart();
            // CrazyGames can mute the game from its own UI
            try {
              const apply = s => { api.portalMuted = !!(s && s.muteAudio); api.onMuteChange(); };
              apply(cg.game.settings);
              cg.game.addSettingsChangeListener(apply);
            } catch (e) { /* older SDK: no settings */ }
          }
        } else if (window.PokiSDK) {
          poki = window.PokiSDK;
          kind = 'poki';
          // init rejects when an ad blocker is on; the game must keep working anyway.
          await poki.init().catch(() => {});
        }
      } catch (e) {
        console.warn('[portal] SDK init failed, running local', e);
        kind = 'local';
      }
      return kind;
    },

    loadingFinished() {
      try {
        if (kind === 'crazygames') cg.game.loadingStop();
        else if (kind === 'poki') poki.gameLoadingFinished();
        else if (kind === 'playgama') pg.platform.sendMessage('game_ready');
      } catch (e) { console.warn(e); }
    },

    gameplayStart() {
      if (playing) return;
      playing = true;
      try {
        if (kind === 'crazygames') cg.game.gameplayStart();
        else if (kind === 'poki') poki.gameplayStart();
        else if (kind === 'playgama') pg.platform.sendMessage('level_started');
      } catch (e) { console.warn(e); }
    },

    gameplayStop() {
      if (!playing) return;
      playing = false;
      try {
        if (kind === 'crazygames') cg.game.gameplayStop();
        else if (kind === 'poki') poki.gameplayStop();
        else if (kind === 'playgama') pg.platform.sendMessage('level_failed');
      } catch (e) { console.warn(e); }
    },

    happy() {
      try { if (kind === 'crazygames') cg.game.happytime(); } catch (e) { /* optional */ }
    },

    // Between runs. The portals decide whether an ad really plays (they pace it themselves).
    midgame() {
      if (adBusy) return Promise.resolve();
      if (kind === 'crazygames') {
        if (api.adsOff) return Promise.resolve();
        adBusy = true;
        return cgAd('midgame', 3000).then(() => { adBusy = false; });
      }
      if (kind === 'poki') {
        adBusy = true;
        return poki.commercialBreak(() => api.onAdStart())
          .catch(() => {})
          .then(() => { adBusy = false; api.onAdEnd(); });
      }
      if (kind === 'playgama') {
        // Bridge paces interstitials itself (minimum delay from playgama-bridge-config.json)
        adBusy = true;
        return pgAd(() => pg.advertisement.showInterstitial(), 3000).then(() => { adBusy = false; });
      }
      return Promise.resolve();
    },

    // Resolves true only when the player watched the whole ad and earned the reward.
    rewarded() {
      if (adBusy) return Promise.resolve(false);
      adBusy = true;
      if (kind === 'crazygames') {
        // ads off: the player had no way to earn it, so the reward is given (the game hides
        // reward-only offers such as free coins once adsOff is set)
        if (api.adsOff) { adBusy = false; return Promise.resolve(true); }
        return cgAd('rewarded', 6000).then(r => { adBusy = false; return r === 'ok' || r === 'off'; });
      }
      if (kind === 'poki') {
        return poki.rewardedBreak(() => api.onAdStart())
          .catch(() => false)
          .then(ok => { adBusy = false; api.onAdEnd(); return !!ok; });
      }
      if (kind === 'playgama') {
        // same rule as CrazyGames: with no rewarded ads the game hides reward-only offers
        if (api.adsOff) { adBusy = false; return Promise.resolve(true); }
        // reward only on the 'rewarded' state, never on a plain close
        return pgAd(() => pg.advertisement.showRewarded(), 6000)
          .then(r => { adBusy = false; return r === 'rewarded'; });
      }
      // Local: fake a short ad so the flow can be tested.
      api.onAdStart();
      return new Promise(res => setTimeout(() => { adBusy = false; api.onAdEnd(); res(true); }, 900));
    },

    getItem(key) {
      if (kind === 'playgama') return key in store ? store[key] : null;
      if (kind === 'crazygames') { try { return cg.data.getItem(key); } catch (e) { /* fall back */ } }
      try { return localStorage.getItem(key); } catch (e) { return null; }
    },

    setItem(key, value) {
      if (kind === 'playgama') {
        store[key] = value;
        try { pg.storage.set([key], [value]).catch(e => console.warn('[portal] save failed', e)); } catch (e) { console.warn(e); }
        return;
      }
      if (kind === 'crazygames') { try { cg.data.setItem(key, value); return; } catch (e) { /* fall back */ } }
      try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
    },
  };
  return api;
})();
