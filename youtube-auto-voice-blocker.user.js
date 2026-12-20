// ==UserScript==
// @name         YouTube 自動音声ブロック（子供用）
// @description  チャンネル・動画・キーワード単位でYouTube動画を非表示にする。リストは端末内localStorageのみ。外部送信なし。
// @version      1.1.3
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/ediezindell/youtube-blocker/main/youtube-auto-voice-blocker.user.js
// @downloadURL  https://raw.githubusercontent.com/ediezindell/youtube-blocker/main/youtube-auto-voice-blocker.user.js
// ==/UserScript==

(function () {
  'use strict';

  // リダイレクトはしない。m.youtube.com <-> www.youtube.com の往復で
  // 無限再読み込みになるため、そのままのホストで動かす。
  // （リストはホストごとに分かれる。普段使う方で管理すること）

  var STORAGE_KEY = 'yt-auto-voice-blocker-v1';

  var DEFAULT_STATE = {
    channels: [], // [{key: '@handle' | 'UC...' | 'name:チャンネル名', label: '表示名'}]
    videos: [],   // [{id: '動画ID', label: 'タイトル'}]
    keywords: ['ゆっくり', '合成音声', '自動音声', '読み上げ', 'VOICEVOX', 'AIボイス'],
    settings: {
      hideShorts: true,
      hideRelated: true,
      hideComments: true,
      disableAutoplay: true
    },
    pin: ''
  };

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_STATE));
      var parsed = JSON.parse(raw);
      var state = JSON.parse(JSON.stringify(DEFAULT_STATE));
      if (Array.isArray(parsed.channels)) state.channels = parsed.channels;
      if (Array.isArray(parsed.videos)) state.videos = parsed.videos;
      if (Array.isArray(parsed.keywords)) state.keywords = parsed.keywords;
      if (parsed.settings) {
        for (var k in state.settings) {
          if (typeof parsed.settings[k] === 'boolean') state.settings[k] = parsed.settings[k];
        }
      }
      if (typeof parsed.pin === 'string') state.pin = parsed.pin;
      return state;
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_STATE));
    }
  }

  var state = loadState();
  var pinUnlocked = false;
  var sessionAllowedVideos = {}; // PINで一時許可した動画ID
  var autoplayAttemptedFor = '';

  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  function normalize(s) {
    return String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- ID抽出 ----------
  function videoIdFromHref(href) {
    if (!href) return '';
    try {
      var u = new URL(href, location.origin);
      if (u.pathname === '/watch') return u.searchParams.get('v') || '';
      var m = u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{6,})/);
      if (m) return m[1];
      if (u.hostname === 'youtu.be') return u.pathname.slice(1);
    } catch (e) { /* ignore */ }
    return '';
  }

  function isShortsHref(href) {
    try { return new URL(href, location.origin).pathname.indexOf('/shorts/') === 0; }
    catch (e) { return false; }
  }

  // チャンネルリンクから安定したキーを作る。@handle / UC... / c/name / user/name
  function channelKeyFromHref(href) {
    if (!href) return '';
    try {
      var path = new URL(href, location.origin).pathname;
      var m = path.match(/^\/(@[\w.\-]+)/);
      if (m) return normalize(m[1]);
      m = path.match(/^\/channel\/(UC[\w-]+)/);
      if (m) return m[1];
      m = path.match(/^\/(?:c|user)\/([^/]+)/);
      if (m) return 'name:' + normalize(decodeURIComponent(m[1]));
    } catch (e) { /* ignore */ }
    return '';
  }

  // ---------- ブロック判定 ----------
  function blockedReason(info) {
    if (!info) return '';
    if (info.videoId && !sessionAllowedVideos[info.videoId]) {
      for (var i = 0; i < state.videos.length; i++) {
        if (state.videos[i].id === info.videoId) return '動画ブラックリスト';
      }
    }
    if (info.channelKey) {
      for (var j = 0; j < state.channels.length; j++) {
        if (normalize(state.channels[j].key) === normalize(info.channelKey)) return 'チャンネルブラックリスト';
      }
    }
    if (info.channelName) {
      var nameKey = 'name:' + normalize(info.channelName);
      var normName = normalize(info.channelName);
      for (var k = 0; k < state.channels.length; k++) {
        if (normalize(state.channels[k].key) === nameKey) return 'チャンネルブラックリスト';
        // キーが@ハンドルでも、名前しか取れない画面（ミックスリスト初期表示等）で当たるよう
        // ラベル一致でもブロックする。表記ゆれ（「東京ディズニーリゾート公式」と
        // 「東京ディズニーリゾート公式/TokyoDisneyResortOfficial」）は包含で吸収する
        var candidates = [state.channels[k].label || ''];
        var keyStr = String(state.channels[k].key || '');
        if (keyStr.indexOf('name:') === 0) candidates.push(keyStr.slice(5));
        // 「名前/EnglishName」表記は分割した各部でも当てる
        candidates = candidates.concat(candidates.join('/').split('/'));
        var nameParts = [normName].concat(info.channelName.split('/').map(normalize));
        for (var c = 0; c < candidates.length; c++) {
          var cand = normalize(candidates[c]);
          if (!cand) continue;
          for (var p = 0; p < nameParts.length; p++) {
            if (nameParts[p] && (cand === nameParts[p] ||
                nameParts[p].indexOf(cand) !== -1 || cand.indexOf(nameParts[p]) !== -1)) {
              return 'チャンネルブラックリスト';
            }
          }
        }
      }
    }
    var haystack = normalize((info.title || '') + ' ' + (info.channelName || ''));
    for (var n = 0; n < state.keywords.length; n++) {
      var kw = normalize(state.keywords[n]);
      if (kw && haystack.indexOf(kw) !== -1) return 'キーワード「' + state.keywords[n] + '」';
    }
    if (state.settings.hideShorts && info.isShorts) return 'Shorts';
    return '';
  }

  // ---------- カード情報の抽出 ----------
  var CARD_SELECTORS = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-channel-renderer',
    'yt-lockup-view-model',
    'ytm-rich-item-renderer',
    'ytm-video-with-context-renderer',
    'ytm-compact-video-renderer',
    'ytm-channel-list-item-renderer',
    'ytm-media-item',
    'ytm-video-card-renderer',
    'ytm-rich-grid-media',
    'ytd-reel-item-renderer',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2'
  ].join(',');

  function textOf(el) { return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : ''; }

  function extractCardInfo(card) {
    var videoLink = card.querySelector('a[href*="/watch?v="], a[href^="/shorts/"], a[href*="/live/"]');
    var channelLink = card.querySelector(
      'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]'
    );
    var titleEl = card.querySelector(
      '[id="video-title"], [id="video-title-link"], .yt-lockup-metadata-view-model__title, ' +
      '.yt-lockup-metadata-view-model-wiz__title, .shortsLockupViewModelHostMetadataTitle, ' +
      '.shortsLockupViewModelHostOutsideMetadataTitle, h3 a, h3, [class*="title"] a'
    );
    var title = '';
    if (titleEl) title = titleEl.getAttribute('title') || textOf(titleEl);
    if (!title && videoLink) title = videoLink.getAttribute('title') || videoLink.getAttribute('aria-label') || '';

    var channelName = '';
    var byline = card.querySelector(
      '#channel-name a, #channel-name, .ytd-channel-name a, yt-formatted-string#text a, ' +
      '.yt-lockup-metadata-view-model__metadata a, [class*="byline"] a'
    );
    if (byline) channelName = textOf(byline);
    if (!channelName && channelLink) channelName = textOf(channelLink);
    if (!channelName) {
      // モバイル版はチャンネル名がリンクでなくメタデータの素テキストのことがある
      // 例: 「しまじろうチャンネル（YouTube） • 21万回視聴 • 1 か月前」
      var meta = card.querySelector(
        '.yt-lockup-metadata-view-model__metadata, .yt-content-metadata-view-model, ' +
        '[class*="metadata"]'
      );
      var metaText = textOf(meta);
      if (metaText) {
        var first = metaText.split('•')[0].trim();
        if (first && !/回視聴|views|か月前|日前|時間前|分前|年前|週間前/.test(first)) {
          channelName = first;
        }
      }
    }

    // 実測（2026-12-20 m.youtube.com）: チャンネル名はタイトルリンク内の
    // 裸のテキストノード（末尾「•」付き）で、byline専用要素は無い。
    // アバターリンクは aria-label「チャンネル「名前」に移動します」。
    if (!channelName || !channelLink) {
      var scope = card;
      for (var depth = 0; depth < 8 && scope; depth++) {
        if (!channelLink) {
          channelLink = scope.querySelector(
            'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]'
          );
        }
        if (!channelName && channelLink) {
          var aria = channelLink.getAttribute('aria-label') || '';
          var m = aria.match(/チャンネル「(.+?)」に移動/);
          if (m) channelName = m[1];
        }
        if (!channelName) {
          var walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
          var node;
          while ((node = walker.nextNode())) {
            var t = (node.textContent || '').trim();
            if (/•$/.test(t) && t.length > 1 && !/回視聴/.test(t)) {
              channelName = t.replace(/•$/, '').trim();
              break;
            }
          }
        }
        if (channelLink && channelName) break;
        // 隣のカードまで広げない: 別動画のリンクを含む祖先では止める
        var parent = scope.parentElement;
        if (!parent) break;
        var ids = {};
        parent.querySelectorAll('a[href*="/watch?v="]').forEach(function (a) {
          var id = videoIdFromHref(a.getAttribute('href'));
          if (id) ids[id] = true;
        });
        if (Object.keys(ids).length > 1) break;
        scope = parent;
      }
    }

    // チャンネルカード自体（検索結果のチャンネル行）
    var isChannelCard = /channel-renderer|channel-list-item/.test(card.tagName.toLowerCase());
    if (isChannelCard && !channelName) {
      var nameEl = card.querySelector('#text, h3, [class*="title"]');
      channelName = textOf(nameEl);
    }

    var vid = videoLink ? videoIdFromHref(videoLink.getAttribute('href')) : '';
    var ckey = channelLink ? channelKeyFromHref(channelLink.getAttribute('href')) : '';
    // カードからチャンネルが取れない棚アイテム等はoEmbed取得結果で補う
    var cached = vid && typeof oembedCache !== 'undefined' ? oembedCache[vid] : null;
    if (cached && !cached.pending && !cached.failed) {
      if (!channelName) channelName = cached.channelName;
      if (!ckey) ckey = cached.channelKey;
    }
    return {
      videoId: vid,
      isShorts: videoLink ? isShortsHref(videoLink.getAttribute('href')) : false,
      channelKey: ckey,
      channelName: channelName,
      title: title
    };
  }

  // ---------- スタイル ----------
  function injectStyle() {
    if (document.getElementById('ytb-style')) return;
    var style = document.createElement('style');
    style.id = 'ytb-style';
    style.textContent = [
      '.ytb-hidden{display:none !important;}',
      '.ytb-card{position:relative !important;}',
      '.ytb-block-btn{position:absolute;top:6px;right:6px;z-index:20;width:30px;height:30px;',
      'border:none;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;font-size:17px;',
      'line-height:30px;text-align:center;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent;}',
      // Shorts棚・導線
      'body.ytb-hide-shorts ytd-reel-shelf-renderer,',
      'body.ytb-hide-shorts ytd-rich-shelf-renderer[is-shorts],',
      'body.ytb-hide-shorts grid-shelf-view-model,',
      'body.ytb-hide-shorts ytm-reel-shelf-renderer,',
      'body.ytb-hide-shorts ytd-guide-entry-renderer:has(a[href="/shorts"]),',
      'body.ytb-hide-shorts ytd-mini-guide-entry-renderer:has(a[href="/shorts"]),',
      'body.ytb-hide-shorts ytm-pivot-bar-item-renderer:has(a[href="/shorts"])',
      '{display:none !important;}',
      // 関連動画（再生リストは残す）
      'body.ytb-hide-related ytd-watch-next-secondary-results-renderer,',
      'body.ytb-hide-related #related.ytd-watch-flexy',
      '{display:none !important;}',
      // コメント
      'body.ytb-hide-comments ytd-comments,',
      'body.ytb-hide-comments #comments.ytd-watch-flexy,',
      'body.ytb-hide-comments ytm-comment-section-renderer',
      '{display:none !important;}',
      // プレイヤー内の終了画面・カードのおすすめ
      '.ytp-endscreen-content,.ytp-ce-element,.ytp-cards-teaser{display:none !important;}',
      // 管理UI
      '#ytb-fab{position:fixed;left:12px;bottom:12px;z-index:99998;width:40px;height:40px;',
      'border:none;border-radius:50%;background:rgba(0,0,0,.6);color:#fff;font-size:19px;cursor:pointer;}',
      '@media (max-width:700px){#ytb-fab{bottom:88px;}}',
      '#ytb-panel{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);',
      'display:flex;align-items:center;justify-content:center;font-family:-apple-system,sans-serif;}',
      '#ytb-panel .ytb-box{background:#fff;color:#111;border-radius:14px;max-width:560px;width:92vw;',
      'max-height:88vh;overflow:auto;padding:18px;font-size:15px;line-height:1.5;}',
      '#ytb-panel h2{font-size:17px;margin:0 0 10px;}',
      '#ytb-panel h3{font-size:15px;margin:16px 0 6px;}',
      '#ytb-panel .ytb-row{display:flex;gap:8px;align-items:center;margin:6px 0;}',
      '#ytb-panel input[type=text],#ytb-panel textarea{flex:1;padding:9px;border:1px solid #bbb;',
      'border-radius:8px;font-size:15px;min-width:0;}',
      '#ytb-panel button{padding:9px 14px;border:none;border-radius:8px;background:#111;color:#fff;',
      'font-size:15px;cursor:pointer;}',
      '#ytb-panel button.ytb-sub{background:#eee;color:#111;}',
      '#ytb-panel .ytb-item{display:flex;justify-content:space-between;gap:8px;align-items:center;',
      'padding:6px 0;border-bottom:1px solid #eee;word-break:break-all;}',
      '#ytb-panel .ytb-item button{background:#eee;color:#111;padding:5px 10px;font-size:13px;flex:none;}',
      '#ytb-menu{position:fixed;z-index:99999;background:#fff;color:#111;border-radius:12px;',
      'box-shadow:0 4px 24px rgba(0,0,0,.35);padding:8px;font-family:-apple-system,sans-serif;min-width:230px;}',
      '#ytb-menu button{display:block;width:100%;text-align:left;background:none;border:none;',
      'padding:12px;font-size:16px;cursor:pointer;border-radius:8px;}',
      '#ytb-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;',
      'background:#111;color:#fff;border-radius:10px;padding:12px 16px;font-size:15px;',
      'font-family:-apple-system,sans-serif;display:flex;gap:14px;align-items:center;max-width:92vw;}',
      '#ytb-toast button{background:none;border:none;color:#7cc4ff;font-size:15px;cursor:pointer;padding:0;}',
      '#ytb-overlay{position:fixed;inset:0;z-index:99997;background:#111;color:#fff;',
      'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;',
      'font-family:-apple-system,sans-serif;text-align:center;padding:24px;}',
      '#ytb-overlay button{padding:12px 22px;border:none;border-radius:10px;font-size:16px;cursor:pointer;}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function applyBodyClasses() {
    if (!document.body) return;
    document.body.classList.toggle('ytb-hide-shorts', !!state.settings.hideShorts);
    document.body.classList.toggle('ytb-hide-related', !!state.settings.hideRelated);
    document.body.classList.toggle('ytb-hide-comments', !!state.settings.hideComments);
  }

  // ---------- PIN ----------
  function requirePin() {
    if (!state.pin || pinUnlocked) return true;
    var input = window.prompt('保護者PINを入力してください');
    if (input !== null && input === state.pin) { pinUnlocked = true; return true; }
    if (input !== null) window.alert('PINが違います');
    return false;
  }

  // ---------- トースト ----------
  var toastTimer = null;
  function showToast(message, undoFn) {
    var old = document.getElementById('ytb-toast');
    if (old) old.remove();
    var toast = document.createElement('div');
    toast.id = 'ytb-toast';
    var span = document.createElement('span');
    span.textContent = message;
    toast.appendChild(span);
    if (undoFn) {
      var btn = document.createElement('button');
      btn.textContent = '元に戻す';
      btn.addEventListener('click', function () {
        if (!requirePin()) return;
        undoFn(); toast.remove(); scanSoon();
      });
      toast.appendChild(btn);
    }
    document.body.appendChild(toast);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.remove(); }, 6000);
  }

  // ---------- ブロック操作 ----------
  function addChannelBlock(info) {
    var key = info.channelKey || (info.channelName ? 'name:' + normalize(info.channelName) : '');
    if (!key) {
      // カードから特定できない場合は手入力で必ずブロックできるようにする
      var input = window.prompt('チャンネル名または@ハンドルを入力してください');
      if (!input || !input.trim()) return;
      input = input.trim();
      if (input.charAt(0) === '@') { key = input; info = { channelName: input }; }
      else { key = 'name:' + normalize(input); info = { channelName: input }; }
    }
    var label = (info.channelName && info.channelName.length <= 40) ? info.channelName : key;
    if (!state.channels.some(function (c) { return normalize(c.key) === normalize(key); })) {
      state.channels.push({ key: key, label: label });
      saveState();
    }
    showToast('チャンネル「' + label + '」をブロックしました', function () {
      state.channels = state.channels.filter(function (c) { return normalize(c.key) !== normalize(key); });
      saveState();
    });
    scanSoon();
  }

  function addVideoBlock(info) {
    if (!info.videoId) { window.alert('動画を特定できませんでした'); return; }
    var label = info.title || info.videoId;
    if (!state.videos.some(function (v) { return v.id === info.videoId; })) {
      state.videos.push({ id: info.videoId, label: label });
      saveState();
    }
    showToast('この動画をブロックしました', function () {
      state.videos = state.videos.filter(function (v) { return v.id !== info.videoId; });
      saveState();
    });
    scanSoon();
  }

  function openBlockMenu(anchorBtn, info) {
    var old = document.getElementById('ytb-menu');
    if (old) old.remove();
    var menu = document.createElement('div');
    menu.id = 'ytb-menu';
    var rect = anchorBtn.getBoundingClientRect();
    menu.style.top = Math.min(rect.bottom + 6, window.innerHeight - 190) + 'px';
    menu.style.left = Math.max(8, Math.min(rect.left - 200, window.innerWidth - 250)) + 'px';

    function item(label, fn, skipPin) {
      var b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        menu.remove();
        if (skipPin || requirePin()) fn();
      });
      menu.appendChild(b);
    }
    if (info.videoId) item('この動画をブロック', function () { addVideoBlock(info); });
    // チャンネル項目は常に出す。特定できない場合は手入力に落とす
    item('このチャンネルをブロック' + (info.channelName ? '（' + info.channelName + '）' : ''),
      function () { addChannelBlock(info); });
    item('キャンセル', function () {}, true);
    document.body.appendChild(menu);
    setTimeout(function () {
      document.addEventListener('click', function handler(ev) {
        if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', handler); }
      });
    }, 0);
  }

  // ---------- カード走査 ----------
  function scanCards() {
    var cards = document.querySelectorAll(CARD_SELECTORS);
    cards.forEach(function (card) {
      if (card.closest('#ytb-panel')) return;
      // 入れ子のrendererは外側だけ処理する（内側にはアバターリンクが無く
      // チャンネルを特定できない。chirag127/youtube-video-blocker-userscript MIT参考）
      if (card.parentElement && card.parentElement.closest(CARD_SELECTORS)) return;
      var info = extractCardInfo(card);
      // チャンネル不明カードはoEmbedで補完してから再判定する
      if (info.videoId && !info.channelKey && !info.channelName) fetchOembed(info.videoId);
      if (!info.videoId && !info.channelKey && !info.channelName) return;
      var signature = info.videoId + '|' + info.channelKey + '|' + info.channelName + '|' + info.title;
      if (card.dataset.ytbSignature === signature && card.dataset.ytbDone === '1') return;
      card.dataset.ytbSignature = signature;
      card.dataset.ytbDone = '1';
      var vlink = card.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
      card.dataset.ytbHref = vlink ? vlink.getAttribute('href') : '';

      var reason = blockedReason(info);
      card.classList.toggle('ytb-hidden', !!reason);
      if (reason) return;

      card.classList.add('ytb-card');
      var existing = card.querySelector(':scope > .ytb-block-btn');
      if (existing) existing.remove();
      var btn = document.createElement('button');
      btn.className = 'ytb-block-btn';
      btn.type = 'button';
      btn.textContent = '⊘';
      btn.setAttribute('aria-label', 'ブロック');
      btn.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        openBlockMenu(btn, extractCardInfo(card));
      }, true);
      card.appendChild(btn);
    });
  }

  function invalidateCards() {
    document.querySelectorAll('[data-ytb-done]').forEach(function (el) {
      delete el.dataset.ytbDone;
    });
  }

  // ---------- 再生ページのガード ----------
  // SPA遷移後はページ内データが前動画のまま/無いため、oEmbedで補う
  var oembedCache = {};
  var fetchStatus = '';
  function fetchOembed(videoId) {
    if (!videoId || oembedCache[videoId]) return;
    var pending = Object.keys(oembedCache).filter(function (k) { return oembedCache[k].pending; }).length;
    if (pending >= 5) return;
    oembedCache[videoId] = { pending: true };
    fetchStatus = '取得中';
    var done = function (info, how) {
      oembedCache[videoId] = info || { failed: true };
      fetchStatus = info ? how : '失敗';
      guardWatchPage();
      scanCards();
    };
    var oembedUrl = 'https://www.youtube.com/oembed?url=' +
      encodeURIComponent('https://www.youtube.com/watch?v=' + videoId) + '&format=json';
    fetch(oembedUrl).then(function (r) {
      if (!r.ok) throw new Error('oembed ' + r.status);
      return r.json();
    }).then(function (data) {
      done({
        channelName: data.author_name || '',
        channelKey: channelKeyFromHref(data.author_url || ''),
        title: data.title || ''
      }, 'oEmbed');
    }).catch(function () {
      // 同一オリジンの再生ページHTMLから author / channelId を拾う
      fetch(location.origin + '/watch?v=' + videoId, { credentials: 'include' })
        .then(function (r) { return r.ok ? r.text() : ''; })
        .then(function (html) {
          var pos = html.indexOf('"videoId":"' + videoId + '"');
          var win = pos === -1 ? html : html.slice(Math.max(0, pos - 2000), pos + 6000);
          var am = win.match(/"author":"((?:[^"\\]|\\.)*)"/);
          var cm = win.match(/"channelId":"(UC[\w-]+)"/);
          if (!am && !cm) { done(null); return; }
          var name = '';
          if (am) { try { name = JSON.parse('"' + am[1] + '"'); } catch (e) { name = am[1]; } }
          done({ channelName: name, channelKey: cm ? cm[1] : '', title: '' }, 'HTML');
        }).catch(function () { done(null); });
    });
  }

  function currentWatchInfo() {
    if (location.pathname !== '/watch') return null;
    var videoId = new URLSearchParams(location.search).get('v') || '';
    var ownerLink = document.querySelector(
      'ytd-video-owner-renderer a[href^="/@"], ytd-video-owner-renderer a[href^="/channel/"], ' +
      '#owner a[href^="/@"], #owner a[href^="/channel/"]'
    );
    var titleEl = document.querySelector('h1.ytd-watch-metadata, h1.title, #title h1');
    var channelName = ownerLink ? textOf(ownerLink) : '';
    if (!channelName) {
      // 実測（2026-12-20 m.youtube.com再生ページ）: チャンネル名はリンクでなく
      // 「チャンネル名 チャンネル登録者数 ○○万人」というボタンのテキスト
      var btns = document.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var t = textOf(btns[i]);
        var idx = t.indexOf('チャンネル登録者数');
        if (idx > 0) { channelName = t.slice(0, idx).trim(); break; }
      }
    }
    if (!channelName) {
      // ミックスリスト初期表示はパネルが占めて所有者エリアが出ない。
      // 現在の動画のプレイリスト項目「作成者: チャンネル名」から拾う
      var itemLinks = document.querySelectorAll('a[href*="v=' + videoId + '"]');
      for (var k = 0; k < itemLinks.length; k++) {
        var label = itemLinks[k].getAttribute('aria-label') || textOf(itemLinks[k]);
        var cm = label.match(/作成者:\s*(.+?)\s*[\d,]+回視聴/);
        if (cm) { channelName = cm[1].trim(); break; }
      }
    }
    var channelKey = ownerLink ? channelKeyFromHref(ownerLink.getAttribute('href')) : '';
    if (!channelName || !channelKey) {
      // ページ内データ（ytInitialPlayerResponse等）から直接取る。
      // 表示テキストはアクセシビリティ名と実DOMで食い違うことがあるため最優先
      var scripts = document.querySelectorAll('script');
      for (var s = 0; s < scripts.length; s++) {
        var txt = scripts[s].textContent || '';
        var pos = txt.indexOf('"videoId":"' + videoId + '"');
        if (pos === -1) continue;
        var win = txt.slice(Math.max(0, pos - 2000), pos + 4000);
        var am = win.match(/"author":"((?:[^"\\]|\\.)*)"/);
        var cm2 = win.match(/"channelId":"(UC[\w-]+)"/);
        if (am && !channelName) {
          try { channelName = JSON.parse('"' + am[1] + '"'); } catch (e) { channelName = am[1]; }
        }
        if (cm2 && !channelKey) channelKey = cm2[1];
        if (channelName && channelKey) break;
      }
    }
    if (!channelKey) {
      var metaLink = document.querySelector('link[itemprop="url"][href*="/@"], link[itemprop="url"][href*="/channel/"]');
      if (metaLink) channelKey = channelKeyFromHref(metaLink.getAttribute('href'));
    }
    if (!channelName) {
      var metaAuthor = document.querySelector('meta[itemprop="name"], meta[name="author"]');
      if (metaAuthor) channelName = metaAuthor.getAttribute('content') || '';
    }
    if (!channelKey) {
      // 実測: タイトルボタンのaria-labelに「タイトル @handle 高評価…」と入る
      var labelled = document.querySelectorAll('[aria-label*=" @"]');
      for (var j = 0; j < labelled.length; j++) {
        var aria2 = labelled[j].getAttribute('aria-label') || '';
        var hm = aria2.match(/(@[\w.-]+)/);
        var docTitle = document.title.replace(/ - YouTube$/, '');
        if (hm && docTitle && aria2.indexOf(docTitle.slice(0, 20)) !== -1) { channelKey = hm[1]; break; }
      }
    }
    var cached = oembedCache[videoId];
    if (cached && !cached.pending && !cached.failed) {
      if (!channelName) channelName = cached.channelName;
      if (!channelKey) channelKey = cached.channelKey;
    } else if (!channelName && !channelKey) {
      fetchOembed(videoId);
    }
    return {
      videoId: videoId,
      isShorts: false,
      channelKey: channelKey,
      channelName: channelName,
      title: titleEl ? textOf(titleEl) : document.title.replace(/ - YouTube$/, '')
    };
  }

  var redirectedFor = '';
  function guardWatchPage() {
    var info = currentWatchInfo();
    if (!info || !info.videoId) return;
    if (sessionAllowedVideos[info.videoId]) return;
    var reason = blockedReason(info);
    if (!reason) return;
    var video = document.querySelector('video');
    if (video && !video.paused) { try { video.pause(); } catch (e) { /* ignore */ } }
    if (redirectedFor === info.videoId) return;
    redirectedFor = info.videoId;
    // ブロック画面を出す代わりにトップへ戻す（ミックスリストの次動画もここで止まる）
    try { sessionStorage.setItem('ytb-redirected', reason); } catch (e) { /* ignore */ }
    location.replace(location.origin + '/');
  }

  function disableAutoplay() {
    if (!state.settings.disableAutoplay || location.pathname !== '/watch') return;
    var videoId = new URLSearchParams(location.search).get('v') || '';
    if (!videoId || autoplayAttemptedFor === videoId) return;
    var toggle = document.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]');
    if (toggle) {
      autoplayAttemptedFor = videoId;
      toggle.click();
    }
  }

  // ---------- 管理パネル ----------
  function parseManualInput(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    var vid = videoIdFromHref(s);
    if (vid && (/youtube\.com|youtu\.be/.test(s))) return { type: 'video', id: vid, label: s };
    var key = channelKeyFromHref(s);
    if (key && /youtube\.com/.test(s)) return { type: 'channel', key: key, label: key };
    if (/^@[\w.\-]+$/.test(s)) return { type: 'channel', key: normalize(s), label: s };
    if (/^UC[\w-]{10,}$/.test(s)) return { type: 'channel', key: s, label: s };
    return { type: 'keyword', keyword: s };
  }

  function openPanel() {
    if (!requirePin()) return;
    var old = document.getElementById('ytb-panel');
    if (old) old.remove();
    var panel = document.createElement('div');
    panel.id = 'ytb-panel';
    // YouTubeのTrusted Types制約でinnerHTMLが例外になるためDOM APIで組む
    function h(tag, cls, text) {
      var el = document.createElement(tag);
      if (cls) el.className = cls;
      if (text != null) el.textContent = text;
      return el;
    }
    function render() {
      panel.textContent = '';
      var box = h('div', 'ytb-box');
      box.appendChild(h('h2', '', 'ブロック管理 v1.1.3'));
      var dbg = currentWatchInfo();
      if (dbg) {
        box.appendChild(h('div', '',
          '現在の判定: videoId=' + dbg.videoId +
          ' / channelName=' + (dbg.channelName || '(空)') +
          ' / channelKey=' + (dbg.channelKey || '(空)') +
          ' / reason=' + (blockedReason(dbg) || '(なし)') +
          ' / 取得=' + (fetchStatus || '(未実行)')));
      }

      var addRow = h('div', 'ytb-row');
      var addInput = h('input');
      addInput.type = 'text';
      addInput.placeholder = '動画URL / チャンネルURL / @handle / キーワード';
      var addBtn = h('button', '', '追加');
      addBtn.addEventListener('click', function () {
        var parsed = parseManualInput(addInput.value);
        if (!parsed) return;
        if (parsed.type === 'video') {
          if (!state.videos.some(function (v) { return v.id === parsed.id; })) {
            state.videos.push({ id: parsed.id, label: parsed.label });
          }
        } else if (parsed.type === 'channel') {
          if (!state.channels.some(function (c) { return normalize(c.key) === normalize(parsed.key); })) {
            state.channels.push({ key: parsed.key, label: parsed.label });
          }
        } else if (state.keywords.indexOf(parsed.keyword) === -1) {
          state.keywords.push(parsed.keyword);
        }
        saveState(); invalidateCards(); render(); scanSoon();
      });
      addRow.appendChild(addInput); addRow.appendChild(addBtn);
      box.appendChild(addRow);

      box.appendChild(h('h3', '', '表示設定'));
      [['hideShorts', 'Shortsを隠す'], ['hideRelated', '関連動画を隠す'],
       ['hideComments', 'コメントを隠す'], ['disableAutoplay', '自動再生を切る']
      ].forEach(function (pair) {
        var label = h('label', 'ytb-row');
        var boxEl = h('input');
        boxEl.type = 'checkbox';
        boxEl.checked = !!state.settings[pair[0]];
        boxEl.addEventListener('change', function () {
          state.settings[pair[0]] = boxEl.checked;
          saveState(); applyBodyClasses(); invalidateCards(); scanSoon();
        });
        label.appendChild(boxEl);
        label.appendChild(document.createTextNode(' ' + pair[1]));
        box.appendChild(label);
      });

      function listSection(title, items, kind) {
        box.appendChild(h('h3', '', title + '（' + items.length + '）'));
        if (!items.length) {
          var none = h('div', '', '（なし）');
          none.style.opacity = '.6';
          box.appendChild(none);
          return;
        }
        items.forEach(function (it, i) {
          var row = h('div', 'ytb-item');
          var labelText = kind === 'keyword' ? it : (it.label || it.key || it.id);
          var span = h('span', '', labelText);
          if (kind === 'channel') {
            var sub = h('span', '', ' ' + it.key);
            sub.style.opacity = '.55';
            span.appendChild(sub);
          }
          var del = h('button', '', '削除');
          del.addEventListener('click', function () {
            items.splice(i, 1);
            saveState(); invalidateCards(); render(); scanSoon();
          });
          row.appendChild(span); row.appendChild(del);
          box.appendChild(row);
        });
      }
      listSection('ブロック中のチャンネル', state.channels, 'channel');
      listSection('ブロック中の動画', state.videos, 'video');
      listSection('キーワード', state.keywords, 'keyword');

      box.appendChild(h('h3', '', '保護者PIN'));
      var pinRow = h('div', 'ytb-row');
      var pinInput = h('input');
      pinInput.type = 'text';
      pinInput.setAttribute('inputmode', 'numeric');
      pinInput.placeholder = state.pin ? '設定済み（変更する場合のみ入力）' : '未設定';
      var pinBtn = h('button', 'ytb-sub', 'PINを設定');
      pinBtn.addEventListener('click', function () {
        var v = pinInput.value.trim();
        state.pin = v;
        pinUnlocked = true;
        saveState(); render();
        showToast(v ? 'PINを設定しました' : 'PINを解除しました');
      });
      pinRow.appendChild(pinInput); pinRow.appendChild(pinBtn);
      box.appendChild(pinRow);

      box.appendChild(h('h3', '', '書き出し / 読み込み'));
      var ta = h('textarea');
      ta.rows = 4;
      ta.placeholder = '書き出しボタンでここに表示。読み込みは貼り付けてから読み込みボタン';
      box.appendChild(ta);
      var ioRow = h('div', 'ytb-row');
      var exportBtn = h('button', 'ytb-sub', '書き出し');
      exportBtn.addEventListener('click', function () {
        var copy = JSON.parse(JSON.stringify(state));
        delete copy.pin;
        ta.value = JSON.stringify(copy);
        ta.select();
      });
      var importBtn = h('button', 'ytb-sub', '読み込み');
      importBtn.addEventListener('click', function () {
        try {
          var parsed = JSON.parse(ta.value);
          if (Array.isArray(parsed.channels)) state.channels = parsed.channels;
          if (Array.isArray(parsed.videos)) state.videos = parsed.videos;
          if (Array.isArray(parsed.keywords)) state.keywords = parsed.keywords;
          if (parsed.settings) state.settings = Object.assign({}, state.settings, parsed.settings);
          saveState(); applyBodyClasses(); invalidateCards(); render(); scanSoon();
          showToast('読み込みました');
        } catch (e) {
          window.alert('JSONの形式が違います');
        }
      });
      var spacer = h('span');
      spacer.style.flex = '1';
      var closeBtn = h('button', '', '閉じる');
      closeBtn.addEventListener('click', function () { panel.remove(); });
      ioRow.appendChild(exportBtn); ioRow.appendChild(importBtn);
      ioRow.appendChild(spacer); ioRow.appendChild(closeBtn);
      box.appendChild(ioRow);

      panel.appendChild(box);
    }

    panel.addEventListener('click', function (ev) { if (ev.target === panel) panel.remove(); });
    render();
    document.body.appendChild(panel);
  }

  function ensureFab() {
    if (!document.body || document.getElementById('ytb-fab')) return;
    var fab = document.createElement('button');
    fab.id = 'ytb-fab';
    fab.type = 'button';
    fab.textContent = '⊘';
    fab.setAttribute('aria-label', 'ブロック管理');
    fab.addEventListener('click', openPanel);
    document.body.appendChild(fab);
  }

  // ---------- 起動・監視 ----------
  var scanTimer = null;
  function scanSoon() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 250);
  }

  // モバイル下部ナビの「ショート」はCSSだけでは拾えないことがあるため文字で消す
  function hideShortsNav() {
    if (!state.settings.hideShorts) return;
    document.querySelectorAll(
      'ytm-pivot-bar-item-renderer, ytd-guide-entry-renderer, ytd-mini-guide-entry-renderer'
    ).forEach(function (item) {
      var t = textOf(item);
      if (t === 'ショート' || t === 'Shorts') item.classList.add('ytb-hidden');
    });
  }

  // ミックスリスト等のプレイリスト項目を隠す。
  // 実測: 項目はサムネイルlink＋タイトルlinkのみで、タイトルlinkの
  // textContent/aria-labelに「タイトル 作成者: チャンネル名 ○○回視聴…」が入る
  function scanPlaylistItems() {
    var links = document.querySelectorAll('a[href*="&index="], a[href*="?index="]');
    var seen = {};
    links.forEach(function (link) {
      var href = link.getAttribute('href') || '';
      var videoId = videoIdFromHref(href);
      if (!videoId || seen[href]) return;
      var label = link.getAttribute('aria-label') || textOf(link);
      var m = label.match(/作成者:\s*(.+?)\s*[\d,]+回視聴/);
      if (!m && !link.querySelector('h3')) return; // サムネイル側はタイトル側で処理
      seen[href] = true;
      var info = {
        videoId: videoId,
        isShorts: false,
        channelKey: '',
        channelName: m ? m[1].trim() : '',
        title: label
      };
      if (!blockedReason(info)) return;
      var el = link;
      for (var depth = 0; depth < 5 && el.parentElement; depth++) {
        var parent = el.parentElement;
        var ids = {};
        parent.querySelectorAll('a[href*="/watch?v="]').forEach(function (a) {
          var id = videoIdFromHref(a.getAttribute('href'));
          if (id) ids[id] = true;
        });
        if (Object.keys(ids).length > 1) break;
        el = parent;
      }
      el.classList.add('ytb-hidden');
      // 同じ項目のサムネイルlinkも隠す
      document.querySelectorAll('a[href="' + href.replace(/"/g, '') + '"]').forEach(function (a) {
        a.classList.add('ytb-hidden');
      });
    });
  }

  function scan() {
    if (!document.body) return;
    injectStyle();
    try {
      var redirected = sessionStorage.getItem('ytb-redirected');
      if (redirected) {
        sessionStorage.removeItem('ytb-redirected');
        showToast('ブロック対象のためトップに戻りました（' + redirected + '）');
      }
    } catch (e) { /* ignore */ }
    applyBodyClasses();
    ensureFab();
    hideShortsNav();
    scanCards();
    scanPlaylistItems();
    guardWatchPage();
    disableAutoplay();
  }

  injectStyle();
  document.addEventListener('DOMContentLoaded', scan);
  window.addEventListener('load', scan);
  // 注入タイミングによってはDOMContentLoadedを過ぎていることがある
  if (document.readyState !== 'loading') scanSoon();
  document.addEventListener('yt-navigate-finish', function () {
    autoplayAttemptedFor = '';
    invalidateCards();
    scanSoon();
  });
  window.addEventListener('popstate', scanSoon);

  var observer = new MutationObserver(function (mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var t = mutations[i].target;
      if (t && t.closest && t.closest('#ytb-panel,#ytb-menu,#ytb-toast,#ytb-overlay')) continue;
      // 自分が挿入した要素だけの変化では再走査しない（無限ループ防止）
      var added = mutations[i].addedNodes;
      var onlyOwn = added.length > 0;
      for (var j = 0; j < added.length; j++) {
        var n = added[j];
        if (n.nodeType !== 1) continue;
        if (n.classList && (n.classList.contains('ytb-block-btn') || n.id === 'ytb-fab')) continue;
        onlyOwn = false;
        break;
      }
      if (onlyOwn) continue;
      scanSoon();
      return;
    }
  });
  function startObserver() {
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    else document.addEventListener('DOMContentLoaded', startObserver);
  }
  startObserver();
  // 定期実行は再生ガードとFAB維持だけ。全カード走査を繰り返すとiPadで重くなるため
  setInterval(function () {
    if (!document.body) return;
    injectStyle(); applyBodyClasses(); ensureFab(); hideShortsNav();
    guardWatchPage(); disableAutoplay();
  }, 2000);
})();
