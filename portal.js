// One small API over the CrazyGames HTML5 SDK v3, the Poki HTML5 SDK v2, or nothing (local play).
// build.mjs injects exactly one portal SDK <script> into index.html; without one the game runs "local".
window.Portal = (() => {
  let kind = 'local';
  let cg = null;      // window.CrazyGames.SDK
  let poki = null;    // window.PokiSDK
  let playing = false;
  let adBusy = false;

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
    portalMuted: false,
    adsOff: false,      // true once the portal showed it serves no ads this session
    get kind() { return kind; },

    async init() {
      try {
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
      } catch (e) { console.warn(e); }
    },

    gameplayStart() {
      if (playing) return;
      playing = true;
      try {
        if (kind === 'crazygames') cg.game.gameplayStart();
        else if (kind === 'poki') poki.gameplayStart();
      } catch (e) { console.warn(e); }
    },

    gameplayStop() {
      if (!playing) return;
      playing = false;
      try {
        if (kind === 'crazygames') cg.game.gameplayStop();
        else if (kind === 'poki') poki.gameplayStop();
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
      // Local: fake a short ad so the flow can be tested.
      api.onAdStart();
      return new Promise(res => setTimeout(() => { adBusy = false; api.onAdEnd(); res(true); }, 900));
    },

    getItem(key) {
      if (kind === 'crazygames') { try { return cg.data.getItem(key); } catch (e) { /* fall back */ } }
      try { return localStorage.getItem(key); } catch (e) { return null; }
    },

    setItem(key, value) {
      if (kind === 'crazygames') { try { cg.data.setItem(key, value); return; } catch (e) { /* fall back */ } }
      try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
    },
  };
  return api;
})();
