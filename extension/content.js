(() => {
  function isContextValid() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  if (!isContextValid()) return;

  if (window.__vcClipperActiveCheck && window.__vcClipperActiveCheck()) {
    return;
  }
  window.__vcClipperActiveCheck = isContextValid;

  const IS_TOP_WINDOW = (window === window.top);

  // Clean up any leftover DOM nodes from an earlier extension reload
  try {
    document.querySelectorAll('#vc-clipper-panel, #vc-native-markers, #vc-drag-shield, #vc-video-highlight, #vc-crop-overlay, #vc-flash-overlay').forEach((el) => el.remove());
  } catch (_) {}

  try {
    if (performance && typeof performance.setResourceTimingBufferSize === 'function') {
      performance.setResourceTimingBufferSize(1000);
    }
  } catch (_) {}

  let myFrameId = IS_TOP_WINDOW ? 0 : -1;
  chrome.runtime.sendMessage({ type: 'GET_MY_FRAME_ID' })
    .then((res) => {
      if (typeof res?.frameId === 'number') myFrameId = res.frameId;
    })
    .catch(() => {});

  // Default hotkey: Shift + F8
  let currentHotkey = {
    code: 'F8',
    key: 'F8',
    shiftKey: true,
    ctrlKey: false,
    altKey: false,
    label: 'Shift+F8'
  };

  let isRecordingHotkey = false;
  let suppressContextMenuUntil = 0;
  let hotkeyActiveDown = false;
  let autoUpdateEnabled = true;
  let availableUpdateVersion = '';
  let isHistoryOpen = false;
  let historyItems = [];
  let historyPage = 0;
  const HISTORY_PAGE_SIZE = 10;

  (async () => {
    if (!isContextValid()) return;
    try {
      const data = await chrome.storage.local.get(['vcHotkeyV2', 'vcAutoUpdateV1']);
      if (data?.vcHotkeyV2?.code) {
        currentHotkey = data.vcHotkeyV2;
        updateHotkeyButtonText();
      }
      if (typeof data?.vcAutoUpdateV1 === 'boolean') {
        autoUpdateEnabled = data.vcAutoUpdateV1;
        updateAutoUpdateUI();
        if (IS_TOP_WINDOW) {
          chrome.runtime.sendMessage({ type: 'SET_AUTOUPDATE', enabled: autoUpdateEnabled }).catch(() => {});
        }
      }
    } catch (_) {}
  })();

  try {
    chrome.storage.onChanged.addListener((changes) => {
      if (!isContextValid()) return;
      if (changes.vcHotkeyV2?.newValue) {
        currentHotkey = changes.vcHotkeyV2.newValue;
        updateHotkeyButtonText();
      }
      if (typeof changes.vcAutoUpdateV1?.newValue === 'boolean') {
        autoUpdateEnabled = changes.vcAutoUpdateV1.newValue;
        updateAutoUpdateUI();
      }
    });
  } catch (_) {}

  function relayToTab(payload) {
    if (!isContextValid()) return;
    chrome.runtime.sendMessage({
      type: 'RELAY_TO_TAB',
      payload
    }).catch(() => {});
  }

  let activeVideoFps = 30;

  function formatTime(sec, includeFrames = true) {
    const fps = Math.max(1, Math.round(activeVideoFps || 30));
    const totalFrames = Math.max(0, Math.round((Number(sec) || 0) * fps));
    const frames = totalFrames % fps;
    const totalSecs = Math.floor(totalFrames / fps);
    const hrs = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    const base = hrs > 0
      ? `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
      : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return includeFrames ? `${base}:${String(frames).padStart(2, '0')}` : base;
  }

  function parseTimeInput(str) {
    const clean = (str || '').trim().replace(',', '.');
    if (!clean) return null;
    const parts = clean.split(':').map(Number);
    if (parts.some(isNaN)) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 1) return parts[0];
    return null;
  }

  // Parse time edited in the DevilDownload panel inputs (supports MM:SS:FF and HH:MM:SS:FF frame notation)
  function parsePanelTimeInput(str) {
    const clean = (str || '').trim().replace(',', '.');
    if (!clean) return null;
    const fps = Math.max(1, Math.round(activeVideoFps || 30));
    const parts = clean.split(':').map(Number);
    if (parts.some(isNaN)) return null;
    if (parts.length === 4) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2] + (parts[3] / fps);
    }
    if (parts.length === 3) {
      return parts[0] * 60 + parts[1] + (parts[2] / fps);
    }
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    if (parts.length === 1) {
      return parts[0];
    }
    return null;
  }

  function getElementShadowRoot(el) {
    if (!el) return null;
    if (el.shadowRoot) return el.shadowRoot;
    try {
      if (typeof chrome !== 'undefined' && chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === 'function') {
        return chrome.dom.openOrClosedShadowRoot(el) || null;
      }
    } catch (_) {}
    return null;
  }

  // Deep querySelectorAll that traverses into open and closed Shadow DOMs inside a specific root
  function queryAllDeep(selector, root = document) {
    const results = [];
    if (!root) return results;
    try {
      results.push(...root.querySelectorAll(selector));
    } catch (_) {}
    const allEls = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const el of allEls) {
      const sr = getElementShadowRoot(el);
      if (sr) {
        results.push(...queryAllDeep(selector, sr));
      }
    }
    return results;
  }

  function isBlurredDecorativeVideo(v) {
    if (!v) return false;
    try {
      let anc = v;
      for (let i = 0; i < 5 && anc && anc !== document.body && anc !== document.documentElement; i++) {
        const st = window.getComputedStyle(anc);
        if (st.filter && st.filter.includes('blur(')) {
          return true;
        }
        const ident = `${anc.className || ''} ${anc.id || ''}`.toLowerCase();
        if (i < 4 && /(blur-bg|ambient|cinematics|glow-bg|divblurbackground)/i.test(ident) && (v.muted || st.pointerEvents === 'none')) {
          return true;
        }
        anc = anc.parentElement;
      }
    } catch (_) {}
    return false;
  }

  // Check if an element and all of its ancestors up to <body> are visibly rendered (catches opacity:0 on parent virtual swiper slides!)
  function isElementVisiblyRendered(el) {
    if (!el) return false;
    try {
      const ownSt = window.getComputedStyle(el);
      if (ownSt.display === 'none' || ownSt.visibility === 'hidden' || Number(ownSt.opacity) < 0.05) {
        return false;
      }
      let curr = el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
      for (let i = 0; i < 28 && curr && curr !== document.body && curr !== document.documentElement; i++) {
        const st = window.getComputedStyle(curr);
        if (st.display === 'none' || Number(st.opacity) < 0.05) {
          return false;
        }
        const rn = curr.getRootNode ? curr.getRootNode() : null;
        curr = curr.parentElement || (rn && rn.host ? rn.host : null);
      }
    } catch (_) {}
    return true;
  }

  function isLikelyAdOrPreviewVideo(v) {
    if (!v) return false;
    if (v.closest?.('a[href]')) {
      const r = v.getBoundingClientRect();
      if (r.width < 260 && r.height < 200 && v.muted) return true;
    }
    if (v.closest?.('.ad-showing, .ad-interrupting')) return true;
    if (v.closest?.('shreddit-ad-post, shreddit-dynamic-ad-link, [promoted], [data-promoted="true"]')) return true;
    if (v.closest?.('#inline-preview-player, ytd-video-preview, ytd-thumbnail-overlay-loading-preview-renderer, ytd-moving-thumbnail-renderer')) return true;
    if (isBlurredDecorativeVideo(v)) return true;
    const src = v.currentSrc || v.src || '';
    if (src && isAdStreamUrl(src)) return true;
    const ident = `${v.className || ''} ${v.id || ''} ${v.parentElement?.className || ''}`.toLowerCase();
    return /\b(ad-|ads-|preroll|midroll|ima-ad|vast|ya-video-ad)\b/.test(ident);
  }

  // Count all non-blurred <video> elements (or multiple feed item cards) inside a container to detect single-slide boundaries
  function countAllNonBlurredVideosIn(container) {
    if (!container || !container.querySelectorAll) return 0;
    const cards = container.querySelectorAll('article, [data-e2e="recommend-list-item-container"], ytd-reel-video-renderer, shreddit-post');
    if (cards.length > 1) return cards.length;
    const vids = container.querySelectorAll('video');
    let count = 0;
    for (const x of vids) {
      if (isBlurredDecorativeVideo(x)) continue;
      count++;
      if (count > 1) return count;
    }
    return count;
  }

  // Count <video> elements inside a container that are currently visible inside the viewport (ignores off-screen or opacity:0 preloaded virtual swiper slides on TikTok/VK Clips/Shorts)
  function countVisibleVideosIn(container) {
    if (!container || !container.querySelectorAll) return 0;
    const vids = container.querySelectorAll('video');
    let count = 0;
    for (const x of vids) {
      if (isBlurredDecorativeVideo(x)) continue;
      const r = x.getBoundingClientRect();
      if (r.width < 100 || r.height < 65) continue;
      const visTop = Math.max(0, r.top);
      const visBottom = Math.min(window.innerHeight, r.bottom);
      const visH = visBottom - visTop;
      const cy = (r.top + r.bottom) / 2;
      if (visH < Math.min(window.innerHeight, r.height) * 0.45 || cy < window.innerHeight * 0.08 || cy > window.innerHeight * 0.92) continue;
      if (!isElementVisiblyRendered(x)) continue;
      count++;
      if (count > 1) return count;
    }
    return count;
  }

  // Climb up to the outer player container wrapping <video> and its control bar (supports Shadow DOM & display:contents)
  function getPlayerContainer(videoEl) {
    if (!videoEl) return null;
    const ytHost = videoEl.closest?.('.html5-video-player, #movie_player');
    if (ytHost) return ytHost;

    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl !== document.body && fsEl !== document.documentElement) {
      if (fsEl.contains?.(videoEl) || isNodeRelatedToPlayer(videoEl, fsEl, fsEl)) {
        return fsEl;
      }
    }

    const vRect = videoEl.getBoundingClientRect();
    let curr = videoEl;
    let bestPlayerRoot = videoEl;

    for (let depth = 0; depth < 16; depth++) {
      const rootNode = curr.getRootNode ? curr.getRootNode() : null;
      const parent = curr.parentElement || (rootNode && rootNode.host ? rootNode.host : null);
      if (!parent || parent === document.body || parent === document.documentElement) break;

      const pRect = parent.getBoundingClientRect();
      // Skip display:contents or 0-height/0-width layout wrappers without breaking the climb
      if (pRect.width === 0 || pRect.height === 0) {
        curr = parent;
        continue;
      }

      const singleVideoInside = countAllNonBlurredVideosIn(parent) <= 1;
      // Never climb into a page layout wrapper that includes the site's navigation sidebar, top header, or chat/aside panel (e.g. TikTok left nav, Twitch right chat)
      const hasSiteNav = hasPageLevelNav(parent, vRect);

      // Allow climbing into a taller vertical player card when a 16:9, 4:3, 1:1, or 3:4 video sits inside a 9:16 feed player card (e.g. TikTok / VK Clips / Shorts)
      const isVerticallyCenteredInCard =
        singleVideoInside &&
        !hasSiteNav &&
        pRect.height <= window.innerHeight + 60 &&
        pRect.top >= -40 &&
        pRect.bottom <= window.innerHeight + 60 &&
        Math.abs((pRect.top + pRect.bottom) / 2 - (vRect.top + vRect.bottom) / 2) <= 220;

      // Never climb into a container that extends more than 52px below the video (post footers/titles/comments below video, e.g. Coub), unless it's a single-video feed player card
      const extendsTooFarBelow = !isVerticallyCenteredInCard && pRect.bottom > vRect.bottom + 52;
      const sameHeightAsVideo =
        isVerticallyCenteredInCard ||
        (!extendsTooFarBelow &&
          pRect.height <= vRect.height * 1.2 + 56 &&
          pRect.height >= vRect.height * 0.75);

      // Only allow climbing into a much wider pillarbox container (e.g. OK.ru / Vimeo / TikTok / VK theater box) if an explicit player progress/timeline bar inside it actually spans wider than the video!
      let hasWiderControls = false;
      if (pRect.width > vRect.width + 40 && singleVideoInside && !hasSiteNav) {
        const wideCandidates = queryAllDeep(
          '[class*="progress" i], [class*="seek" i], [class*="timeline" i], [class*="time_bar" i], [class*="slider" i], [data-e2e*="progress" i], [role="slider"]',
          parent
        );
        for (const wc of wideCandidates) {
          const wr = wc.getBoundingClientRect();
          if (wr.width > vRect.width + 30 && wr.width <= pRect.width + 12 && wr.top >= pRect.top && wr.height <= 48) {
            hasWiderControls = true;
            break;
          }
        }
      }
      const isCenteredPillarbox =
        singleVideoInside &&
        !hasSiteNav &&
        hasWiderControls &&
        Math.abs((pRect.left + pRect.right) / 2 - (vRect.left + vRect.right) / 2) <= 180 &&
        (pRect.height <= vRect.height + 56 || isVerticallyCenteredInCard);

      if (
        hasSiteNav ||
        !sameHeightAsVideo ||
        pRect.width < vRect.width * 0.75 ||
        (pRect.width > vRect.width + 24 && !isCenteredPillarbox)
      ) {
        break;
      }
      curr = parent;
      bestPlayerRoot = parent;
    }
    return bestPlayerRoot;
  }

  function hasPageLevelNav(container, vRect) {
    if (!container || !container.querySelectorAll) return false;
    const navs = container.querySelectorAll(
      'nav, header, aside, [role="navigation"], [role="complementary"], [data-e2e*="nav-"], [data-a-target*="right-column"], [class*="chat-shell" i]'
    );
    for (const nav of navs) {
      const nr = nav.getBoundingClientRect();
      if (nr.width === 0 || nr.height === 0) continue;
      // Only treat as a page-level navigation bar if it is a top site masthead, left page sidebar, or right page sidebar/chat column outside the video
      const isTopSiteHeader =
        nr.top <= 16 &&
        nr.width >= window.innerWidth * 0.65 &&
        nr.height <= 95 &&
        nr.bottom <= vRect.top + 32;
      const isLeftPageSidebar =
        nr.left <= 24 &&
        nr.right <= vRect.left + 20 &&
        nr.height >= window.innerHeight * 0.4;
      const isRightPageSidebar =
        nr.right >= window.innerWidth - 24 &&
        nr.left >= vRect.right - 20 &&
        nr.height >= window.innerHeight * 0.4 &&
        nr.width >= 180;
      if (isTopSiteHeader || isLeftPageSidebar || isRightPageSidebar) {
        return true;
      }
    }
    return false;
  }

  // Check if an element belongs to the video player or its ancestor/descendant tree
  function isNodeRelatedToPlayer(node, videoEl, playerRoot) {
    if (!node || !videoEl) return false;
    if (node === videoEl || node === playerRoot) return true;
    if (node.id === 'vc-clipper-panel' || node.id === 'vc-native-markers' || node.id === 'vc-drag-shield' || node.id === 'vc-video-highlight' || node.id === 'vc-crop-overlay' || node.id === 'vc-flash-overlay') return true;
    if (node.closest?.('#vc-clipper-panel, #vc-native-markers, #vc-drag-shield, #vc-video-highlight, #vc-crop-overlay, #vc-flash-overlay')) return true;
    if (playerRoot && playerRoot.contains?.(node)) return true;
    if (node !== document.body && node !== document.documentElement && node.contains?.(videoEl) && countAllNonBlurredVideosIn(node) <= 1) return true;
    // Check if node is a sibling player control/overlay inside the same single-video container (e.g. TikTok/Ranvik controls)
    let p = videoEl.parentElement;
    for (let d = 0; d < 14 && p && p !== document.body && p !== document.documentElement; d++) {
      if (p.contains?.(node)) {
        if (countAllNonBlurredVideosIn(p) <= 1 || !hasPageLevelNav(p, videoEl.getBoundingClientRect())) return true;
        break;
      }
      p = p.parentElement;
    }
    // Also check across Shadow DOM boundaries
    let curr = node;
    for (let i = 0; i < 10 && curr; i++) {
      if (curr === playerRoot || curr === videoEl) return true;
      const rn = curr.getRootNode ? curr.getRootNode() : null;
      curr = curr.parentElement || (rn && rn.host ? rn.host : null);
    }
    return false;
  }

  // Intersect video bounding rect with overflow-clipping ancestors AND detect opaque page sections covering the bottom of background videos (e.g. ivi.tv)
  function getVisibleVideoRect(videoEl, playerRoot, skipOcclusionCheck = false) {
    const raw = videoEl.getBoundingClientRect();
    let left = raw.left;
    let top = raw.top;
    let right = raw.right;
    let bottom = raw.bottom;

    // 1. First, if <video> uses object-fit:contain inside a wider pillarbox or taller vertical letterbox,
    // compute the intrinsic rendered video frame against the <video> element's own layout box (`raw`) BEFORE ancestor/scroll clipping!
    if (
      videoEl.videoWidth > 0 &&
      videoEl.videoHeight > 0 &&
      !videoEl.closest?.('.html5-video-player, #movie_player')
    ) {
      let objFit = '';
      try {
        objFit = (window.getComputedStyle(videoEl).objectFit || '').toLowerCase();
      } catch (_) {}
      if (objFit !== 'cover' && objFit !== 'fill') {
        const boxW = raw.width;
        const boxH = raw.height;
        const vidAspect = videoEl.videoWidth / videoEl.videoHeight;
        const renderedW = Math.round(boxH * vidAspect);
        const renderedH = Math.round(boxW / vidAspect);
        if (boxH >= 75 && renderedW >= 130 && boxW > renderedW * 1.2) {
          const padX = Math.round((boxW - renderedW) / 2);
          left = raw.left + padX;
          right = left + renderedW;
        } else if (boxW >= 130 && renderedH >= 70 && boxH > renderedH * 1.2) {
          const padY = Math.round((boxH - renderedH) / 2);
          top = raw.top + padY;
          bottom = top + renderedH;
        }
      }
    }

    // 2. Intersect with overflow-clipping ancestors (never walk above the active fullscreen element, since #top-layer is not clipped by ancestor overflow!)
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    let curr = (fsEl && videoEl === fsEl) ? null : videoEl.parentElement;
    for (let i = 0; i < 12 && curr && curr !== fsEl && curr !== document.body && curr !== document.documentElement; i++) {
      try {
        const st = window.getComputedStyle(curr);
        if (/(hidden|clip|auto|scroll)/.test(`${st.overflow} ${st.overflowX} ${st.overflowY}`)) {
          const cr = curr.getBoundingClientRect();
          // Only clip against real positioned layout containers (>= 130x75) that actually overlap the video;
          // in CSS, a position:static element with overflow:hidden does NOT clip position:absolute descendants!
          if (
            cr.width >= 130 &&
            cr.height >= 75 &&
            st.position !== 'static' &&
            cr.bottom > raw.top + 30 &&
            cr.top < raw.bottom - 30 &&
            cr.right > raw.left + 30 &&
            cr.left < raw.right - 30
          ) {
            // Only clip horizontally if this ancestor does NOT contain a player timeline bar extending outside `cr` (e.g. Vimeo sets overflow:hidden on .css-mbocqp while .vp-progress spans the full theater bar!)
            let containsWiderTimeline = false;
            if (cr.width < (right - left) - 20) {
              const barEl = curr.querySelector?.('.vp-progress, [class*="progressBar" i], [class*="seekBar" i], [class*="timeline" i], [role="slider"]');
              if (barEl) {
                const br = barEl.getBoundingClientRect();
                if (br.width > cr.width + 20 || br.left < cr.left - 12 || br.right > cr.right + 12) {
                  containsWiderTimeline = true;
                }
              }
            }
            if (!containsWiderTimeline) {
              left = Math.max(left, cr.left);
              right = Math.min(right, cr.right);
            }
            top = Math.max(top, cr.top);
            bottom = Math.min(bottom, cr.bottom);
          }
        }
      } catch (_) {}
      const rootNode = curr.getRootNode ? curr.getRootNode() : null;
      curr = curr.parentElement || (rootNode && rootNode.host ? rootNode.host : null);
    }

    // 3. Visual occlusion check: if a page block (like "Сезоны" on ivi.tv) overlaps the bottom portion of a wide landscape hero <video>
    const isDedicatedVideoFeedSite = /(youtube\.com|tiktok\.com|vk\.com|vk\.ru|vkvideo\.ru|rutube\.ru|ok\.ru|vimeo\.com|twitch\.tv|reddit\.com|instagram\.com|x\.com|twitter\.com)$/i.test(
      window.location.hostname
    );
    const isWideLandscapeHero =
      !isDedicatedVideoFeedSite &&
      (right - left) > window.innerWidth * 0.65 &&
      (!videoEl.videoHeight || videoEl.videoWidth >= videoEl.videoHeight);
    let wasOccludedBySection = false;
    if (!skipOcclusionCheck && !fsEl && isWideLandscapeHero && bottom - top > 180 && right - left > 200) {
      const testX = Math.max(10, Math.min(window.innerWidth - 10, Math.round(left + (right - left) * 0.35)));
      let occludedBottom = bottom;

      for (let testY = Math.min(window.innerHeight - 5, Math.round(bottom - 10)); testY > top + 120; testY -= 20) {
        let hitList = [];
        try {
          hitList = document.elementsFromPoint(testX, testY) || [];
        } catch (_) {
          break;
        }
        let blockedByPageSection = false;
        for (const hitEl of hitList) {
          if (hitEl === videoEl || hitEl.contains?.(videoEl) || isNodeRelatedToPlayer(hitEl, videoEl, playerRoot)) {
            // Reached the video, its ancestor container, or player control layer first -> not occluded at this Y!
            break;
          }
          const st = window.getComputedStyle(hitEl);
          if (st.pointerEvents === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.15) continue;
          const bg = st.backgroundColor || '';
          let hasOpaqueBg = false;
          if (bg && bg !== 'transparent') {
            const rgbaMatch = bg.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i);
            if (rgbaMatch) {
              hasOpaqueBg = parseFloat(rgbaMatch[1]) >= 0.85;
            } else if (/^rgb\(/i.test(bg)) {
              hasOpaqueBg = true;
            }
          }
          const hr = hitEl.getBoundingClientRect();
          // If an unrelated wide page container with background or content sits in front of the video's bottom
          if (hasOpaqueBg && hr.width > (right - left) * 0.6 && hr.top > top + 80) {
            blockedByPageSection = true;
            occludedBottom = Math.min(occludedBottom, hr.top);
            break;
          }
        }
        if (!blockedByPageSection) {
          break;
        }
        occludedBottom = Math.min(occludedBottom, testY);
      }

      if (occludedBottom < bottom && occludedBottom > top + 120) {
        bottom = occludedBottom;
        wasOccludedBySection = true;
      }
    }

    // Clamp to visible browser viewport so partially scrolled-away videos in vertical feeds (TikTok, Shorts, VK Clips, Reddit)
    // report only their actually visible on-screen area and never place overlays below the window
    left = Math.max(0, left);
    top = Math.max(0, top);
    right = Math.min(window.innerWidth, right);
    bottom = Math.min(window.innerHeight, bottom);

    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
      _wasOccluded: wasOccludedBySection
    };
  }

  let cachedLocalVideo = null;
  let cachedLocalVideoAt = 0;
  let lastUserInteractedVideo = null;
  let lastUserInteractedAt = 0;

  const markUserInteractedVideo = (e) => {
    const path = typeof e?.composedPath === 'function' ? e.composedPath() : [];
    const target = path[0] || e?.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('#vc-clipper-panel, #vc-native-markers, #vc-drag-shield, #vc-video-highlight, #vc-crop-overlay, #vc-flash-overlay')) return;
    let v = target.tagName === 'VIDEO' ? target : target.closest('video');
    if (!v && path.length > 0) {
      v = path.find((el) => el && el.tagName === 'VIDEO') || null;
    }
    if (!v) {
      let anc = target;
      for (let d = 0; d < 6 && anc && anc !== document.body; d++) {
        const vids = queryAllDeep('video', anc).filter((x) => !isBlurredDecorativeVideo(x));
        if (vids.length === 1) {
          v = vids[0];
          break;
        }
        if (vids.length > 1) break;
        const rn = anc.getRootNode ? anc.getRootNode() : null;
        anc = anc.parentElement || (rn && rn.host ? rn.host : null);
      }
    }
    if (v && !isBlurredDecorativeVideo(v) && !isLikelyAdOrPreviewVideo(v)) {
      if (lastUserInteractedVideo !== v) {
        lastUserInteractedVideo = v;
        cachedLocalVideo = null;
      }
      lastUserInteractedAt = Date.now();
    }
  };

  document.addEventListener('pointerdown', (e) => markUserInteractedVideo(e), true);
  // Invalidate cached video immediately when any <video> starts playing (e.g. scrolling to next video on TikTok/Shorts/VK Clips)
  const onAnyVideoPlay = (e) => {
    cachedLocalVideo = null;
    const v = e?.target;
    if (v && v.tagName === 'VIDEO' && !isBlurredDecorativeVideo(v) && !isLikelyAdOrPreviewVideo(v)) {
      if (lastUserInteractedVideo && lastUserInteractedVideo !== v && lastUserInteractedVideo.paused) {
        lastUserInteractedVideo = v;
      }
    }
  };
  document.addEventListener('play', onAnyVideoPlay, true);
  document.addEventListener('playing', onAnyVideoPlay, true);

  function findLocalVideo() {
    const now = Date.now();
    if (cachedLocalVideo && cachedLocalVideo.isConnected && now - cachedLocalVideoAt < 450) {
      const r = cachedLocalVideo.getBoundingClientRect();
      if (
        !cachedLocalVideo.paused &&
        isElementVisiblyRendered(cachedLocalVideo) &&
        r.width >= 130 &&
        r.height >= 70 &&
        r.top >= -40 &&
        r.bottom <= window.innerHeight + 40 &&
        r.bottom >= 120 &&
        r.top <= window.innerHeight - 120
      ) {
        return cachedLocalVideo;
      }
    }

    const videos = queryAllDeep('video');
    const anyPlayingInFeed = videos.some((x) => {
      if (x.paused || x.ended || isBlurredDecorativeVideo(x) || isLikelyAdOrPreviewVideo(x) || !isElementVisiblyRendered(x)) return false;
      const xr = x.getBoundingClientRect();
      return xr.width >= 130 && xr.height >= 70 && xr.bottom >= 100 && xr.top <= window.innerHeight - 100;
    });

    let best = null;
    let bestScore = 0;
    const vpCenterX = window.innerWidth / 2;
    const vpCenterY = window.innerHeight / 2;

    for (const v of videos) {
      // Only skip small muted thumbnail <video> previews wrapped inside an <a> link; never skip feed players or wide videos
      if (v.closest?.('a[href]')) {
        const rawR = v.getBoundingClientRect();
        if (rawR.width < 260 && rawR.height < 200 && v.muted) continue;
      }
      if (!isElementVisiblyRendered(v)) continue;

      const pRoot = getPlayerContainer(v);
      const rect = getVisibleVideoRect(v, pRoot);
      if (rect.bottom < 40 || rect.top > window.innerHeight - 40 || rect.right < 40 || rect.left > window.innerWidth - 40) continue;
      if (rect.width < 130 || rect.height < 70) continue;

      const rawRect = v.getBoundingClientRect();
      const expectedVisibleH = Math.min(window.innerHeight, Math.max(70, rect.height));
      const mostlyInViewport =
        rect.top >= 0 &&
        rect.bottom <= window.innerHeight &&
        (rawRect.bottom <= 0 || rawRect.top >= window.innerHeight
          ? false
          : (Math.min(window.innerHeight, rawRect.bottom) - Math.max(0, rawRect.top)) >= Math.min(window.innerHeight, Math.max(70, rawRect.height)) * 0.55);

      // Use max(rect.height, rect.width * 0.65) for base area score so a wide 16:9 video in a vertical feed isn't penalized vs a 9:16 video
      let score = rect.width * Math.max(rect.height, Math.round(rect.width * 0.65));
      const isAd = isLikelyAdOrPreviewVideo(v);
      if (isAd) {
        score *= 0.02;
      } else {
        score *= 2.5;
      }
      if (Number.isFinite(v.duration) && v.duration > 120) score *= 1.5;

      // Strongly prefer the <video> that is currently playing or unmuted (essential on multi-video feeds like TikTok, Shorts, VK Clips & Reddit)
      const isPlayingNow = !v.paused && !v.ended;
      if (isPlayingNow) score *= 12.0;
      if (!v.muted && v.volume > 0) score *= 2.5;

      // Strong preference for the video the user explicitly clicked, ONLY while it remains mostly in the viewport AND isn't paused while another video is playing
      if (v === lastUserInteractedVideo && !isAd && mostlyInViewport && (!anyPlayingInFeed || isPlayingNow)) {
        score *= 10.0;
      }
      // Sticky lock to current activeVideo so sliders never jump across multi-video thumbnail grids (e.g. ranvik.ru/video), ONLY while mostly in the viewport AND not superseded by a newly playing video
      if (v === activeVideo && !isAd && mostlyInViewport && (!anyPlayingInFeed || isPlayingNow)) {
        score *= 2.5;
      }

      // Check if this video is visually on top at its center point (not behind another <video> slide or a modal backdrop!)
      const cx = Math.max(10, Math.min(window.innerWidth - 10, Math.round(rect.left + rect.width / 2)));
      const cy = Math.max(10, Math.min(window.innerHeight - 10, Math.round(rect.top + rect.height / 2)));
      try {
        const hitList = document.elementsFromPoint(cx, cy) || [];
        let isTopVisible = false;
        for (const hitEl of hitList) {
          if (hitEl.id === 'vc-clipper-panel' || hitEl.id === 'vc-native-markers' || hitEl.id === 'vc-drag-shield' || hitEl.id === 'vc-video-highlight') continue;
          if (hitEl.closest?.('#vc-clipper-panel, #vc-native-markers, #vc-drag-shield, #vc-video-highlight')) continue;
          if (hitEl === v || getElementShadowRoot(hitEl)?.contains?.(v)) {
            isTopVisible = true;
            break;
          }
          if (hitEl.tagName === 'VIDEO' && hitEl !== v && !isBlurredDecorativeVideo(hitEl) && isElementVisiblyRendered(hitEl)) {
            // Covered by another visibly rendered <video> element in front of it!
            isTopVisible = false;
            break;
          }
          if (hitEl.contains?.(v)) {
            // An ancestor container's background is painted BEHIND `v`, never in front of `v`
            continue;
          }
          if (isNodeRelatedToPlayer(hitEl, v, pRoot)) {
            isTopVisible = true;
            break;
          }
          const st = window.getComputedStyle(hitEl);
          if (st.pointerEvents === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.2) continue;
          const bg = st.backgroundColor || '';
          const rgbaMatch = bg.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i);
          if ((rgbaMatch && parseFloat(rgbaMatch[1]) >= 0.5) || /^rgb\(/i.test(bg)) {
            // Covered by an opaque modal / overlay backdrop!
            break;
          }
        }
        if (isTopVisible) {
          score *= 4.5;
        } else {
          score *= 0.1;
        }
      } catch (_) {}

      // Slight bonus for videos closer to the center of the viewport
      const distFromCenter = Math.hypot(cx - vpCenterX, cy - vpCenterY);
      score *= Math.max(0.6, 1.3 - distFromCenter / Math.max(800, window.innerWidth));

      if (score > bestScore) {
        best = v;
        bestScore = score;
      }
    }
    cachedLocalVideo = best;
    cachedLocalVideoAt = now;
    return best;
  }

  function isAdStreamUrl(urlStr) {
    if (!urlStr) return true;
    return /(ttwstatic\.com|tiktok_web_login_static|playback1\.mp4|mradx\.net|target\.my\.com|ads\.vk\.com|googlesyndication\.com|doubleclick\.net|an\.yandex\.ru|yandexadexchange|serving-sys\.|eyeblaster\.|flashtalking\.|adriver\.ru|adfox\.ru|betweendigital\.|buzzoola\.|videonow\.ru|pladform\.ru|2mdn\.net|livecampreview|\/roomad|thumb\.live\.mmcdn\.com|streams\.vcmdiawe\.com|s\.pemsrv\.com|crt\.livesex\.com|exoclick|trafficjunky|juicyads|stripchat|bongacams|\/videopreview\/|\/thumbs169\/|[_-]preview\.(mp4|webm|m3u8)(\?|$))/i.test(urlStr);
  }

  function parsePikabuCdnUrl(urlStr, explicitW = 0, explicitH = 0) {
    if (!urlStr) return null;
    const m = String(urlStr).match(/^(https?:\/\/cs\d*\.pikabu\.ru\/s\/[^"'?\s]+?_(\d+)x(\d+))(?:_(hslp|hlp|slp|lp|sd|low|preview))?(?:p\.(?:webp|jpg|jpeg|png)|\.(?:mp4|webm))?(?:\?.*)?$/i);
    if (!m) return null;
    const base = m[1];
    const rawW = Number(explicitW) || Number(m[2]) || 0;
    const rawH = Number(explicitH) || Number(m[3]) || 0;
    const tag = (m[4] || '').toLowerCase();

    const STANDARD_TIERS = [144, 240, 360, 480, 720, 1080, 1440, 2160];
    let candH = (rawW > 0 && rawH > rawW) ? rawW : rawH;
    if (rawW > rawH && rawW >= 240) {
      const eq = Math.round((rawW * 9) / 16);
      if (eq > candH) candH = eq;
    } else if (rawH > rawW && rawH >= 240) {
      const eq = Math.round((rawH * 9) / 16);
      if (eq > candH) candH = eq;
    }
    let maxHeight = candH;
    for (const t of STANDARD_TIERS) {
      if (Math.abs(candH - t) / t <= 0.08) {
        maxHeight = t;
        break;
      }
    }

    const qualities = [];
    if (tag === 'lp' || (maxHeight <= 240 && tag !== 'slp' && tag !== 'sd' && tag !== 'hslp' && tag !== 'hlp')) {
      qualities.push({ height: 240, audioOnly: false, container: 'mp4', label: '240p (Low)', streamUrl: `${base}_lp.mp4` });
    } else if (tag === 'slp' || (maxHeight <= 480 && tag !== 'sd' && tag !== 'hslp' && tag !== 'hlp')) {
      qualities.push({ height: 480, audioOnly: false, container: 'mp4', label: '480p (SD)', streamUrl: `${base}_slp.mp4` });
      qualities.push({ height: 240, audioOnly: false, container: 'mp4', label: '240p (Low)', streamUrl: `${base}_low.mp4` });
    } else {
      const hdHeight = maxHeight >= 720 ? maxHeight : 720;
      const hdSuffix = tag === 'hlp' ? 'hlp' : 'hslp';
      qualities.push({ height: hdHeight, audioOnly: false, container: 'mp4', label: `${hdHeight}p (HD)`, streamUrl: `${base}_${hdSuffix}.mp4` });
      if (hdSuffix.includes('s')) {
        qualities.push({ height: 480, audioOnly: false, container: 'mp4', label: '480p (SD)', streamUrl: `${base}_sd.mp4` });
      }
      qualities.push({ height: 240, audioOnly: false, container: 'mp4', label: '240p (Low)', streamUrl: `${base}_low.mp4` });
    }
    qualities.push({
      height: 0,
      audioOnly: true,
      container: 'mp3',
      label: '🎵 Audio Only',
      streamUrl: qualities[0].streamUrl
    });

    return {
      base,
      maxHeight: qualities[0].height,
      defaultStreamUrl: qualities[0].streamUrl,
      qualities
    };
  }

  function getPikabuVideoInfo(videoEl) {
    if (!/(^|\.)pikabu\.ru$/i.test(window.location.hostname)) return null;
    const v = videoEl || activeVideo || findLocalVideo();
    if (!v) return null;

    const pkbPlayer = v.closest?.('[data-role="player"]');
    const explicitW = Number(pkbPlayer?.dataset?.vcPkbWidth || v.dataset?.width) || 0;
    const explicitH = Number(pkbPlayer?.dataset?.vcPkbHeight || v.dataset?.height) || 0;

    const candidates = [];
    if (pkbPlayer?.dataset?.vcPkbSource) candidates.push(pkbPlayer.dataset.vcPkbSource);
    if (pkbPlayer?.dataset?.source) candidates.push(pkbPlayer.dataset.source);
    if (v.dataset?.source) candidates.push(v.dataset.source);
    if (v.currentSrc && /^https?:\/\//i.test(v.currentSrc)) candidates.push(v.currentSrc);
    if (v.src && /^https?:\/\//i.test(v.src)) candidates.push(v.src);
    const sourceEl = v.querySelector?.('source[src^="http"]');
    if (sourceEl?.src) candidates.push(sourceEl.src);
    if (v.poster && /^https?:\/\//i.test(v.poster)) candidates.push(v.poster);

    if (pkbPlayer) {
      const bgEl = pkbPlayer.querySelector?.('[style*="pikabu.ru/s/"]');
      const bgStyle = bgEl?.getAttribute?.('style') || '';
      const bgMatch = bgStyle.match(/https?:\/\/cs\d*\.pikabu\.ru\/s\/[^"'()\s]+/i);
      if (bgMatch && bgMatch[0]) candidates.push(bgMatch[0]);
    }

    for (const c of candidates) {
      const info = parsePikabuCdnUrl(c, explicitW, explicitH);
      if (info) return info;
    }
    return null;
  }

  function getPinterestOpenPinStreamUrl() {
    try {
      if (!/(^|\.)pinterest\.[a-z.]+$/i.test(window.location.hostname)) return '';
      const pinMatch = window.location.pathname.match(/\/pin\/(\d+)/i);
      const pinId = pinMatch ? pinMatch[1] : '';
      const scripts = document.querySelectorAll('script[type="application/json"], script[data-relay-response], script#__PWS_DATA__, script#__PWS_INITIAL_PROPS__');
      for (const sc of scripts) {
        const txt = sc.textContent || '';
        if (!txt || !txt.includes('pinimg.com/videos/')) continue;
        if (pinId && !txt.includes(pinId)) continue;
        // Look near the pinId first if present so we pick the opened pin's stream, never a recommendation below
        let slice = txt;
        if (pinId) {
          const idx = txt.indexOf(pinId);
          if (idx !== -1) {
            slice = txt.slice(Math.max(0, idx - 600), Math.min(txt.length, idx + 8000));
          }
        }
        const mp4Match = slice.match(/https?:\\?\/\\?\/v\d*\.pinimg\.com\\?\/videos\\?\/[^"'\s\\]+\.mp4/i);
        if (mp4Match) return mp4Match[0].replace(/\\\//g, '/');
        const hlsMatch = slice.match(/https?:\\?\/\\?\/v\d*\.pinimg\.com\\?\/videos\\?\/[^"'\s\\]+\.m3u8/i);
        if (hlsMatch && !/(_audio\.m3u8|\/audio[-_])/i.test(hlsMatch[0])) return hlsMatch[0].replace(/\\\//g, '/');
      }
    } catch (_) {}
    return '';
  }

  function getDirectVideoSrc(videoEl) {
    const v = videoEl || findLocalVideo();
    if (!v) return '';
    if (v.dataset?.vcStreamUrl && /^https?:\/\//i.test(v.dataset.vcStreamUrl) && !isAdStreamUrl(v.dataset.vcStreamUrl)) {
      return v.dataset.vcStreamUrl;
    }
    const src = (v.currentSrc || v.src || '').replace(/#t=[\d.,:-]+$/i, '');
    if (/^https?:\/\//i.test(src) && !isAdStreamUrl(src)) return src;
    const sourceEl = v.querySelector('source[src^="http"]');
    if (sourceEl?.src) {
      const cleanSource = sourceEl.src.replace(/#t=[\d.,:-]+$/i, '');
      if (!isAdStreamUrl(cleanSource)) return cleanSource;
    }
    const pinStream = getPinterestOpenPinStreamUrl();
    if (pinStream) return pinStream;
    const pkbInfo = getPikabuVideoInfo(v);
    if (pkbInfo?.defaultStreamUrl) return pkbInfo.defaultStreamUrl;
    return '';
  }

  function isDirectSingleFileVideoUrl(urlStr) {
    if (!urlStr || !/^https?:\/\//i.test(urlStr)) return false;
    if (/tiktok\.com$/i.test(window.location.hostname)) return false;
    const lower = urlStr.toLowerCase();
    if (isAdStreamUrl(lower)) return false;
    // Archive.org /details/ pages, Pikabu CDN videos, and TikTok streams have multiple quality tiers
    if (lower.includes('archive.org/')) return false;
    if (lower.includes('/video/tos/') || lower.includes('mime_type=video_mp4') || lower.includes('tiktok')) return false;
    if (/cs\d*\.pikabu\.ru\/s\//i.test(lower) && /_(hslp|hlp|slp|sd|low)\.(mp4|webm)(\?|$)/i.test(lower)) return false;
    if (lower.includes(':hls:') || lower.includes('.m3u8') || lower.includes('.mpd')) return false;
    if (lower.includes('googlevideo.com/videoplayback')) return false;
    if (/[?&](bytestart|range)=/i.test(lower)) return false;
    return /\.(mp4|webm|mov|mkv)(\?|$)/i.test(lower);
  }

  function normalizePerfStreamUrl(u) {
    if (!u || !/^https?:\/\//i.test(u)) return '';
    if (/\.mp4:hls:seg-/i.test(u)) {
      return u.replace(/:hls:seg-[^?]+/i, ':hls:manifest.m3u8');
    }
    if ((u.includes('cdninstagram.com') || u.includes('fbcdn.net')) && /[?&]bytestart=/i.test(u)) {
      return u.replace(/([?&])bytestart=\d+(&byteend=\d+)?/gi, '$1').replace(/[?&]+$/, '');
    }
    return u;
  }

  function getPerformanceStreams() {
    const scored = [];
    const seen = new Set();
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const rawUrl = entries[i].name || '';
        const u = normalizePerfStreamUrl(rawUrl);
        if (!u || seen.has(u)) continue;
        const lower = u.toLowerCase();
        if (isAdStreamUrl(lower)) continue;
        if (/\.(ts|m4s|aac|vtt|srt|jpg|jpeg|png|gif|webp|svg|js|css|woff2?)(\?|$)/i.test(lower)) continue;
        if (/\/(init|seg|segment|chunk|frag|part)[-_][^/]*\.(mp4|webm|m4s)(\?|$)/i.test(lower)) continue;
        if (lower.includes('googlevideo.com/videoplayback') && lower.includes('range=')) continue;
        if (lower.includes('json_preview=1') || lower.includes('vh-canvas-converted')) continue;

        if (
          /(\.m3u8|\.mpd|\.mp4|\.webm)(\?|$|:)/i.test(lower) ||
          lower.includes('manifest.m3u8') ||
          lower.includes('master.m3u8') ||
          lower.includes('manifest.mpd') ||
          (lower.includes('okcdn.ru/') && /[?&]ct=(6|8)\b/i.test(lower) && !lower.includes('bytes=')) ||
          lower.includes('/video/tos/') ||
          lower.includes('mime_type=video_mp4')
        ) {
          if (/\/(audio[-_][^/]*\.m3u8|playlist_a\.m3u8)(\?|$)/i.test(lower)) continue;
          if (/[_-]audio\.m3u8(\?|$)/i.test(lower)) continue;
          if (/[?&]st=audio\b/i.test(lower)) continue;
          if ((lower.includes('fbcdn.net') || lower.includes('cdninstagram.com')) && /\/m78\//i.test(lower)) continue;
          seen.add(u);
          const recencyBonus = Math.max(0, 18 - scored.length * 2);
          if (/\/(index|master|playlist)[-_]\d{3,4}p?\.m3u8(\?|$)/i.test(u)) {
            const masterUrl = u.replace(/\/(index|master|playlist)[-_]\d{3,4}p?\.m3u8(\?|$)/i, '/$1.m3u8$2');
            if (masterUrl !== u && !seen.has(masterUrl)) {
              seen.add(masterUrl);
              scored.push({ u: masterUrl, priority: 105 + recencyBonus });
            }
          }
          let priority = 50;
          if (lower.includes(':hls:manifest.m3u8') || lower.includes('master.m3u8') || /\/index\.m3u8(\?|$)/i.test(lower) || /\/pl\.m3u8(\?|$)/i.test(lower) || lower.includes('.mpd') || (lower.includes('okcdn.ru/') && /[?&]ct=(6|8)\b/i.test(lower))) priority = 100;
          else if (/\/(index|master|playlist)[-_]\d{3,4}p?\.m3u8(\?|$)/i.test(lower) || /\/playlists\/media\/video[-_]/i.test(lower) || /\/stream_(low|sd|max|hd)\.m3u8(\?|$)/i.test(lower)) priority = 35;
          else if (lower.includes('.m3u8')) priority = 90;
          else if (lower.includes('/video/tos/') || lower.includes('mime_type=video_mp4')) priority = 85;
          scored.push({ u, priority: priority + recencyBonus });
        }
      }
    } catch (_) {}
    scored.sort((a, b) => b.priority - a.priority);
    return scored.slice(0, 10).map((item) => item.u);
  }

  function detectFallbackDurationFromDOM(videoEl) {
    if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
      return videoEl.duration;
    }
    const pRoot = videoEl ? getPlayerContainer(videoEl) : document;
    const slashPattern = /\b(\d{1,2}:\d{2}(?::\d{2})?)\s*\/\s*(\d{1,2}:\d{2}(?::\d{2})?)\b/;
    const candidates = queryAllDeep('span, div, time', pRoot || document);
    let maxFoundTime = 0;

    for (const el of candidates) {
      if (el.children && el.children.length > 3) continue;
      const txt = (el.textContent || '').trim();
      if (!txt || txt.length > 40) continue;

      const m = txt.match(slashPattern);
      if (m && m[2]) {
        const parsed = parseTimeInput(m[2]);
        if (parsed && parsed > maxFoundTime) maxFoundTime = parsed;
      }

      if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(txt)) {
        const r = el.getBoundingClientRect();
        if (r.width > 10 && r.top > window.innerHeight * 0.3) {
          const val = parseTimeInput(txt);
          if (val && val > maxFoundTime) maxFoundTime = val;
        }
      }
    }

    if (maxFoundTime > 0) return maxFoundTime;

    const bodyTxt = document.body?.innerText || '';
    const durMatch = bodyTxt.match(/Длит(?:ельность)?:\s*(\d{1,2}:\d{2}(?::\d{2})?)/i);
    if (durMatch && durMatch[1]) {
      const parsed = parseTimeInput(durMatch[1]);
      if (parsed && parsed > 1) return parsed;
    }
    return 0;
  }

  // Compute the outer player bounding box (combines visible vertical bounds from vRect with full horizontal width of playerRoot for Theater Mode / pillarboxed videos)
  function getOuterPlayerRect(videoEl, playerRoot, vRect) {
    if (!playerRoot || playerRoot === videoEl) return vRect;
    const isPortraitVideo = videoEl.videoHeight > 0 && videoEl.videoWidth > 0 && videoEl.videoHeight > videoEl.videoWidth;
    const rawW = videoEl.getBoundingClientRect().width;
    // Portrait/vertical 9:16 videos (TikTok, Shorts, VK Clips, Reels) must never expand horizontally into full-screen pillarboxes.
    // Landscape videos (e.g. 4:3 inside a 16:9 VK Video / YouTube player) SHOULD expand to playerRoot so full-width player timelines match!
    if (isPortraitVideo || (rawW > 0 && vRect.width < rawW * 0.52)) {
      return vRect;
    }
    const pr = playerRoot.getBoundingClientRect();
    if (pr.width < vRect.width * 0.9 || pr.height < vRect.height * 0.75) return vRect;
    const left = Math.max(0, Math.min(vRect.left, pr.left));
    const right = Math.min(window.innerWidth, Math.max(vRect.right, pr.right));
    const top = Math.max(0, Math.min(vRect.top, pr.top));
    // Preserve vRect.bottom if getVisibleVideoRect clipped an occluded background video (like ivi.tv), otherwise allow player controls or single-video feed card bottom
    const wasOccluded = Boolean(vRect._wasOccluded);
    const maxBottomExtent = (pr.height <= window.innerHeight + 40 && countVisibleVideosIn(playerRoot) <= 1)
      ? pr.bottom
      : Math.min(pr.bottom, vRect.bottom + 48);
    const bottom = wasOccluded ? vRect.bottom : Math.min(window.innerHeight, Math.max(vRect.bottom, maxBottomExtent));
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top)
    };
  }

  // Climb from an inner buffered/played fill bar or chapter segment up to the full-width static timeline track container inside playerRoot
  function climbToOuterTimelineTrack(el, pRect, playerRoot) {
    let curr = el;
    for (let depth = 0; depth < 5; depth++) {
      if (curr === playerRoot) break;
      const parent = curr.parentElement;
      if (!parent || parent === document.body || parent === playerRoot) break;
      const pr = parent.getBoundingClientRect();
      const cr = curr.getBoundingClientRect();

      if (parent.querySelector?.('video')) break;
      // Stop before climbing into the main bottom button bar row (which contains multiple buttons/SVGs, Flowplayer/Kodik controls, or timers)
      if ((parent.querySelectorAll?.('button')?.length || 0) >= 2) break;
      if ((parent.querySelectorAll?.('svg')?.length || 0) >= 3) break;
      if (parent.querySelector?.('.fp-play, .fp-volume, .fp-volumebtn, .fp-fullscreen, .fp-elapsed, .fp-duration')) break;

      const currIdent = `${curr.className || ''} ${curr.id || ''} ${curr.getAttribute?.('data-testid') || ''}`.toLowerCase();
      const parentIdent = `${parent.className || ''} ${parent.id || ''} ${parent.getAttribute?.('data-testid') || ''}`.toLowerCase();

      // Never climb out of an explicit timeline track into a generic controls bar (e.g. .fp-timeline -> .fp-controls on Kodik)
      if (
        cr.width >= 80 &&
        /(timeline|progress.?bar|seek.?bar|time.?bar|vjs-progress|plyr__progress)/.test(currIdent) &&
        !/(timeline|progress|seek|time.?bar)/.test(parentIdent)
      ) {
        break;
      }
      if (
        /\b(fp-controls|fp-ui|controls|control-bar|control_bar|toolbar|bottom-bar|panel|header)\b/.test(parentIdent) &&
        !/(timeline|progress|seek|time.?bar)/.test(parentIdent)
      ) {
        break;
      }

      const pText = (parent.textContent || '').trim();
      if (/\d{1,2}:\d{2}(?::\d{2})?\s*\/\s*\d{1,2}:\d{2}/.test(pText)) break;
      if ((pText.match(/\b\d{1,2}:\d{2}\b/g) || []).length >= 2) break;

      // Only climb if parent is actually wider than curr (e.g. climbing from partial progress fill or chapter segment to full track)
      // Do NOT climb if width is identical and parent only adds vertical padding
      if (
        pr.height >= 1 &&
        pr.height <= 36 &&
        Math.abs((pr.top + pr.height / 2) - (cr.top + cr.height / 2)) <= 14 &&
        pr.width > cr.width + 4 &&
        pr.left >= pRect.left - 12 &&
        pr.right <= pRect.right + 12 &&
        pr.bottom <= pRect.bottom + 12
      ) {
        curr = parent;
      } else {
        break;
      }
    }
    return curr;
  }

  function isValidFullTimelineRect(r, pRect, vRect = null) {
    const refRect = vRect || pRect;
    // Allow timeline bars down to 25% of player width (e.g. Alloha & Kodik where right-side controls take up to 58% of the bar)
    if (!r || r.width < Math.max(100, Math.min(pRect.width, refRect.width) * 0.25) || r.width > pRect.width + 12) return false;
    if (r.height < 1 || r.height > 36) return false;
    // Allow bars that either start near pRect.left / vRect.left OR are horizontally centered within pRect (e.g. TikTok theater mode)
    const maxLeftOffset = Math.min(165, pRect.width * 0.28);
    const startsNearLeft = (r.left >= pRect.left - 12 && r.left <= pRect.left + maxLeftOffset) ||
      (vRect && r.left >= vRect.left - 16 && r.left <= vRect.left + Math.min(165, vRect.width * 0.28));
    const isCenteredBar = r.width >= 130 && Math.abs((r.left + r.right) / 2 - (pRect.left + pRect.right) / 2) <= 75;
    if (!startsNearLeft && !isCenteredBar) return false;
    const maxRightOffset = pRect.width * 0.68;
    if (!isCenteredBar && (r.right > pRect.right + 12 || r.right < pRect.right - maxRightOffset)) return false;
    // Allow up to 155px (or 24% of player height) from bottom of player (e.g. Rutube embed on Yandex Video has timeline at 106px above bottom)
    const maxBottomDist = Math.max(155, pRect.height * 0.24);
    if (r.top < pRect.bottom - maxBottomDist || r.bottom > pRect.bottom + 8) return false;
    return true;
  }

  let cachedTimelineEl = null;
  let cachedTimelineVideo = null;
  let cachedTimelineAt = 0;

  function findLocalTimelineRect(videoEl) {
    if (!videoEl) return null;
    const playerRoot = getPlayerContainer(videoEl);
    const vRect = getVisibleVideoRect(videoEl, playerRoot);
    if (vRect.width < 130 || vRect.height < 70) return null;
    const pRect = getOuterPlayerRect(videoEl, playerRoot, vRect);

    // Compute the outer player pane bounds (e.g. on TikTok where a 9:16 or 16:9 video sits inside a dark player pane whose progress bar is at the bottom of the pane)
    // Note: In multi-slide feed columns (like tiktok.com/ru-RU/ after scrolling past slide 1), the outer feed column can be taller than window.innerHeight while its horizontal bounds (cr.left .. cr.right) define the theater pane width!
    let outerPaneRect = pRect;
    let paneCand = videoEl.parentElement || (videoEl.getRootNode?.()?.host || null);
    for (let d = 0; d < 16 && paneCand && paneCand !== document.body && paneCand !== document.documentElement; d++) {
      const cr = paneCand.getBoundingClientRect();
      if (
        cr.width >= vRect.width - 12 &&
        cr.height >= vRect.height - 12 &&
        cr.top <= vRect.top + 36 &&
        cr.bottom >= vRect.bottom - 36 &&
        !hasPageLevelNav(paneCand, vRect) &&
        Math.abs((cr.left + cr.right) / 2 - (vRect.left + vRect.right) / 2) <= 165
      ) {
        const clampedLeft = Math.max(0, cr.left);
        const clampedRight = Math.min(window.innerWidth, cr.right);
        const clampedTop = cr.height <= window.innerHeight + 120 ? Math.max(0, cr.top) : Math.max(0, pRect.top);
        const clampedBottom = cr.height <= window.innerHeight + 120 ? Math.min(window.innerHeight, cr.bottom) : Math.min(window.innerHeight, Math.max(pRect.bottom, window.innerHeight));
        outerPaneRect = {
          left: clampedLeft,
          top: clampedTop,
          right: clampedRight,
          bottom: clampedBottom,
          width: Math.max(0, clampedRight - clampedLeft),
          height: Math.max(0, clampedBottom - clampedTop)
        };
      }
      const pRn = paneCand.getRootNode ? paneCand.getRootNode() : null;
      paneCand = paneCand.parentElement || (pRn && pRn.host ? pRn.host : null);
    }

    const now = Date.now();
    if (
      cachedTimelineEl &&
      cachedTimelineVideo === videoEl &&
      cachedTimelineEl.isConnected &&
      now - cachedTimelineAt < 850
    ) {
      const cr = cachedTimelineEl.getBoundingClientRect();
      const isExplicitCached = Boolean(cachedTimelineEl.dataset?.vcExplicit);
      if (
        cr.width >= 80 &&
        cr.height >= 1 &&
        cr.height <= 36 &&
        (isExplicitCached || isValidFullTimelineRect(cr, pRect, vRect))
      ) {
        const refPRect = (cr.width > pRect.width + 24 || cr.top > pRect.bottom + 8) ? outerPaneRect : pRect;
        return { rect: cr, vRect, pRect: refPRect, isExact: true, isExplicit: isExplicitCached };
      }
    }

    // 1. YouTube Shorts progress bar (MUST be checked BEFORE .html5-video-player because #shorts-player also has .html5-video-player!)
    const isYtShortsPage =
      window.location.hostname.includes('youtube.com') &&
      window.location.pathname.startsWith('/shorts/');
    const shortsHost =
      videoEl.closest('ytd-reel-video-renderer, ytd-shorts, #shorts-player') ||
      (isYtShortsPage ? videoEl.parentElement : null);
    if (shortsHost) {
      const reelRenderer = videoEl.closest('ytd-reel-video-renderer') || document.querySelector('ytd-reel-video-renderer[is-active]') || shortsHost;
      const shortsBar = reelRenderer.querySelector(
        'yt-progress-bar .ytPlayerProgressBarHost, yt-progress-bar [role="slider"], yt-progress-bar, .ytProgressBarLineProgressBarLine, #scrubber'
      );
      if (shortsBar) {
        const sr = shortsBar.getBoundingClientRect();
        if (sr.width > 80 && sr.top >= vRect.bottom - 36 && sr.bottom <= vRect.bottom + 14) {
          return {
            rect: {
              left: sr.left,
              width: sr.width,
              top: sr.top,
              height: Math.max(6, sr.height || 6),
              bottom: sr.top + Math.max(6, sr.height || 6),
              right: sr.left + sr.width
            },
            vRect,
            pRect: vRect,
            isExact: true,
            isExplicit: true
          };
        }
      }
      // YouTube Shorts progress bar sits flush along the bottom edge of the Short video frame
      return {
        rect: {
          left: vRect.left,
          width: vRect.width,
          top: vRect.bottom - 4,
          height: 6,
          bottom: vRect.bottom + 2,
          right: vRect.right
        },
        vRect,
        pRect: vRect,
        isExact: true,
        isExplicit: true
      };
    }

    // 2. YouTube Watch & Embed player progress bar (works even when .ytp-autohide sets opacity: 0 on .ytp-chrome-bottom)
    // Measure horizontal span from .ytp-progress-bar, and exact vertical center from the visible red/gray track (.ytp-progress-list / .ytp-play-progress)
    // so taller hitboxes or new YouTube 2026 control bar heights never shift our markers downward!
    const ytPlayer = videoEl.closest('.html5-video-player, #movie_player');
    if (ytPlayer) {
      const ytBar = ytPlayer.querySelector('.ytp-progress-bar') || ytPlayer.querySelector('.ytp-progress-bar-container');
      if (ytBar) {
        const r = ytBar.getBoundingClientRect();
        const st = window.getComputedStyle(ytBar);
        if (r.width > 80 && st.display !== 'none') {
          let visualTop = r.top;
          let visualHeight = Math.max(4, Math.min(10, r.height || 6));
          const innerTrack =
            ytBar.querySelector('.ytp-progress-list') ||
            ytBar.querySelector('.ytp-play-progress') ||
            ytBar.querySelector('.ytp-load-progress');
          if (innerTrack) {
            const ir = innerTrack.getBoundingClientRect();
            if (ir.height >= 1 && ir.height <= 18 && ir.top > pRect.top + 40 && ir.bottom <= pRect.bottom + 8) {
              visualTop = ir.top;
              visualHeight = Math.max(4, Math.min(10, ir.height));
            }
          }
          const finalTop = visualTop > pRect.top + 40 ? visualTop : (pRect.bottom - 58);
          const safeRect = {
            left: r.left,
            width: r.width,
            top: finalTop,
            height: visualHeight,
            bottom: finalTop + visualHeight,
            right: r.left + r.width
          };
          return { rect: safeRect, vRect, pRect, isExact: true, isExplicit: true };
        }
      }
      // Fallback for YouTube player before controls initialize
      return {
        rect: {
          left: pRect.left + 12,
          width: Math.max(80, pRect.width - 24),
          top: pRect.bottom - 58,
          height: 6
        },
        vRect,
        pRect,
        isExact: true,
        isExplicit: true
      };
    }

    // 3. Search inside playerRoot (and if needed, outer feed player container for shared feed controls like tiktok.com/ru-RU/)
    if (playerRoot) {
      let searchRoot = playerRoot;
      let cand = playerRoot.parentElement;
      for (let step = 0; step < 10 && cand && cand !== document.body && cand !== document.documentElement; step++) {
        if (countAllNonBlurredVideosIn(cand) <= 1 && !hasPageLevelNav(cand, vRect)) {
          searchRoot = cand;
          cand = cand.parentElement;
        } else {
          break;
        }
      }

      // Also prepare outerSearchRoot for feed layouts (like tiktok.com/ru-RU/) where the bottom seekbar may be mounted on the slide <article> or the outer feed column
      let outerSearchRoot = searchRoot;
      let outerCand = searchRoot.parentElement;
      for (let step = 0; step < 14 && outerCand && outerCand !== document.body && outerCand !== document.documentElement; step++) {
        const ocr = outerCand.getBoundingClientRect();
        if (ocr.width >= vRect.width - 12 && !hasPageLevelNav(outerCand, vRect)) {
          outerSearchRoot = outerCand;
          outerCand = outerCand.parentElement;
        } else {
          break;
        }
      }

      const explicitSelectors = [
        '.qsv-seekbar__qsv-progressBar',
        '.fp-timeline',
        '.vp-progress',
        '[class*="ProgressBar_module_progressBar"]',
        '[data-e2e*="video-progress"]',
        '[class*="DivSeekBarContainer"]',
        '[class*="SeekBar"]',
        '[class*="ProgressBar"]',
        '[data-e2e*="progress"]',
        '.xgplayer-progress',
        '.vkvp_time_bar',
        '.videoplayer_timeline',
        '.videoplayer_timeline_wrap',
        '.videoplayer_slider',
        '.videoplayer_slider_wrap',
        '.video_player__slider',
        '.video_player__timeline',
        '.controls_progress',
        '.controls_progress_bar',
        '._slider',
        '[class*="videoplayer_timeline"]',
        '[class*="videoplayer_slider"]',
        '[class*="video_player__slider"]',
        '[class*="video_player__timeline"]',
        '[data-testid="video_player_timeline"]',
        '[data-testid*="timeline" i]',
        '[data-testid*="seek" i]',
        '.vjs-progress-control',
        '.plyr__progress',
        '.jw-slider-time .jw-rail',
        '.rmp-time-total',
        '[role="slider"]',
        'input[type="range"]'
      ];

      const isExplicitBarMountedForVideo = (el) => {
        if (!el) return false;
        try {
          let curr = el;
          for (let i = 0; i < 16 && curr && curr !== document.body && curr !== document.documentElement; i++) {
            const st = window.getComputedStyle(curr);
            // Note: Do NOT reject visibility === 'hidden' because xgplayer / custom players hide their control bar with visibility: hidden on mouse-idle while preserving exact bounding rect!
            if (st.display === 'none') return false;
            if (curr !== rootToScanGuard && !curr.contains(videoEl)) {
              const isSlideItem =
                curr.tagName === 'ARTICLE' ||
                curr.getAttribute?.('data-e2e') === 'recommend-list-item-container' ||
                curr.tagName === 'YTD-REEL-VIDEO-RENDERER' ||
                curr.tagName === 'SHREDDIT-POST';
              if (isSlideItem) return false;
              if (curr.querySelector) {
                const otherVid = curr.querySelector('video');
                if (otherVid && otherVid !== videoEl) return false;
              }
            }
            const rn = curr.getRootNode ? curr.getRootNode() : null;
            curr = curr.parentElement || (rn && rn.host ? rn.host : null);
          }
        } catch (_) {}
        return true;
      };
      let rootToScanGuard = null;

      const evaluateExplicitInRoot = (rootToScan) => {
        rootToScanGuard = rootToScan;
        let bestExplicitRect = null;
        let bestExplicitEl = null;
        let bestExplicitScore = -999;

        const maxAllowedBottom = Math.max(vRect.bottom, pRect.bottom, outerPaneRect.bottom);
        const minAllowedTop = Math.min(vRect.bottom, pRect.bottom) - Math.max(155, pRect.height * 0.25);

        for (const sel of explicitSelectors) {
          const isXgProgress = sel === '.xgplayer-progress';
          const list = queryAllDeep(sel, rootToScan);
          for (const rawEl of list) {
            if (!isExplicitBarMountedForVideo(rawEl)) continue;
            const rawRect = rawEl.getBoundingClientRect();
            const minTrackWidth = Math.min(pRect.width, vRect.width) * 0.72;
            let outerEl = rawRect.width < minTrackWidth ? climbToOuterTimelineTrack(rawEl, outerPaneRect, rootToScan) : rawEl;

            // If outerEl wraps both the seek bar and a right-hand timestamp (e.g. TikTok DivSeekBarContainer with "00:12/00:14"),
            // prefer the child seek-bar track element so sliders don't overlap the timestamp text
            const outerText = (outerEl.textContent || '').trim();
            if (/\d{1,2}:\d{2}(?::\d{2})?\s*\/\s*\d{1,2}:\d{2}/.test(outerText) && outerEl.children?.length >= 2) {
              const or = outerEl.getBoundingClientRect();
              for (const ch of outerEl.children) {
                const chr = ch.getBoundingClientRect();
                if (
                  !(ch.textContent || '').trim() &&
                  chr.width >= or.width * 0.55 &&
                  chr.width < or.width - 20 &&
                  chr.height >= 1 &&
                  chr.height <= 48
                ) {
                  outerEl = ch;
                  break;
                }
              }
            }

            const rawIdent = `${rawEl.className || ''} ${rawEl.id || ''} ${rawEl.getAttribute?.('aria-label') || ''} ${rawEl.getAttribute?.('data-testid') || ''}`.toLowerCase();
            if (/(volume|sound|audio|mute|loudness|brightness|playback.?rate|speed)/i.test(rawIdent)) continue;
            if ((outerEl.querySelectorAll?.('button')?.length || 0) >= 2) continue;
            if ((outerEl.querySelectorAll?.('svg')?.length || 0) >= 3) continue;
            if (outerEl.querySelector?.('.fp-play, .fp-volume, .fp-elapsed, .fp-duration')) continue;
            const r = outerEl.getBoundingClientRect();
            if (!r || r.width < Math.max(90, Math.min(pRect.width, vRect.width) * 0.25) || r.height < 1 || r.height > 48) continue;

            const isCenteredWithVideo =
              r.width >= 130 &&
              ((Math.abs((r.left + r.right) / 2 - (vRect.left + vRect.right) / 2) <= 155 ||
                Math.abs((r.left + r.right) / 2 - (outerPaneRect.left + outerPaneRect.right) / 2) <= 155) ||
                (r.left <= vRect.left + 80 && r.right >= vRect.right - 80)) &&
              r.left >= outerPaneRect.left - 45 &&
              r.right <= outerPaneRect.right + 45;

            const fitsInsideVideoBox =
              r.width <= Math.max(pRect.width, vRect.width) + 28 &&
              ((r.left >= Math.min(pRect.left, vRect.left) - 16 &&
                r.left <= Math.max(pRect.left, vRect.left) + Math.min(260, Math.max(pRect.width, vRect.width) * 0.28)) ||
                isCenteredWithVideo);

            const isValidExplicit =
              (fitsInsideVideoBox || isCenteredWithVideo) &&
              r.top >= minAllowedTop &&
              r.bottom <= maxAllowedBottom + 16;

            if (isValidExplicit) {
              let candScore = 100;
              // Prefer tighter inner track (height <= 14px) over padded outer hit-container
              if (r.height <= 14) candScore += 15;
              // Prefer bars that sit slightly above the very bottom edge (e.g. 12..60px above bottom) over raw 0px bottom edge bars
              const distFromBottom = maxAllowedBottom - (r.top + r.height / 2);
              if (distFromBottom >= 10 && distFromBottom <= 65) candScore += 25;
              if (isXgProgress && distFromBottom < 6) candScore -= 30;
              candScore += Math.min(40, (r.width / Math.max(1, vRect.width)) * 20);

              if (candScore > bestExplicitScore) {
                bestExplicitScore = candScore;
                bestExplicitRect = r;
                bestExplicitEl = outerEl;
              }
            }
          }
        }
        return { bestExplicitRect, bestExplicitEl };
      };

      let { bestExplicitRect, bestExplicitEl } = evaluateExplicitInRoot(searchRoot);
      if (!bestExplicitRect && outerSearchRoot !== searchRoot) {
        ({ bestExplicitRect, bestExplicitEl } = evaluateExplicitInRoot(outerSearchRoot));
      }
      if (bestExplicitRect && bestExplicitEl) {
        bestExplicitEl.dataset.vcExplicit = '1';
        cachedTimelineEl = bestExplicitEl;
        cachedTimelineVideo = videoEl;
        cachedTimelineAt = now;
        const effectivePRect = (bestExplicitRect.width > pRect.width + 24 || bestExplicitRect.top > pRect.bottom + 8)
          ? outerPaneRect
          : pRect;
        return { rect: bestExplicitRect, vRect, pRect: effectivePRect, isExact: true, isExplicit: true };
      }

      // 4. Universal Geometric Detector scoped inside searchRoot
      const allElements = queryAllDeep('div, span, progress, input[type="range"]', searchRoot);
      let bestRect = null;
      let bestEl = null;
      let bestScore = -1;

      for (const rawEl of allElements) {
        if (rawEl.id === 'vc-native-markers' || rawEl.closest?.('#vc-clipper-panel')) continue;
        const el = climbToOuterTimelineTrack(rawEl, pRect, searchRoot);
        const r = el.getBoundingClientRect();

        if (!isValidFullTimelineRect(r, pRect, vRect)) continue;
        if (el.querySelector?.('video')) continue;
        if ((el.querySelectorAll?.('button')?.length || 0) >= 2) continue;
        if ((el.querySelectorAll?.('svg')?.length || 0) >= 3) continue;
        const rawText = (el.textContent || '').trim();
        // Exclude bottom control row containing "00:00 / 10:00" slash timer
        if (/\d{1,2}:\d{2}(?::\d{2})?\s*\/\s*\d{1,2}:\d{2}/.test(rawText)) continue;
        // Exclude middle chapter-title buttons/spacers in the bottom control bar (narrower than 85% of player width with text words)
        if (r.width < pRect.width * 0.85 && /[а-яёa-z]{4,}/i.test(rawText)) continue;

        let score = 0;
        const ident = `${el.className || ''} ${el.id || ''} ${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('role') || ''}`.toLowerCase();
        if (/(volume|sound|audio|mute|loudness|brightness|playback.?rate|speed)/i.test(ident)) continue;
        const parentIdent = `${el.parentElement?.className || ''} ${el.parentElement?.id || ''}`.toLowerCase();
        if (/progress|timeline|time.?bar|seek|scrub|slider|rail|track|line|range/.test(ident)) {
          score += 65;
        } else if (/progress|timeline|time.?bar|seek|scrub|slider|rail|track/.test(parentIdent)) {
          score += 35;
        }

        // Universal structural check: a track element that contains inner horizontal fill/buffer/thumb or chapter segment children
        if (el.children && el.children.length >= 1 && el.children.length <= 120) {
          let hasInnerBarChild = false;
          for (const ch of el.children) {
            const cr = ch.getBoundingClientRect();
            if (
              cr.height >= 1 &&
              cr.height <= r.height + 8 &&
              cr.top >= r.top - 6 &&
              cr.bottom <= r.bottom + 6 &&
              cr.left >= r.left - 4 &&
              cr.width <= r.width + 4 &&
              cr.width >= 4
            ) {
              hasInnerBarChild = true;
              break;
            }
          }
          if (hasInnerBarChild) score += 30;
        }

        // Strongly prefer full-width timeline bars starting near the left edge of the player
        if (r.left - pRect.left <= 48 && r.width >= pRect.width * 0.85) {
          score += 45;
        }

        const style = window.getComputedStyle(el);
        if (style.cursor === 'pointer') score += 20;
        if (r.height >= 3 && r.height <= 16) score += 20;
        score += (r.width / pRect.width) * 40;

        if (score > bestScore) {
          bestScore = score;
          bestRect = r;
          bestEl = el;
        }
      }

      if (bestRect && bestScore >= 40) {
        cachedTimelineEl = bestEl;
        cachedTimelineVideo = videoEl;
        cachedTimelineAt = now;
        return { rect: bestRect, vRect, pRect, isExact: true };
      }
    }

    // 5. Static fallback right along the visible bottom edge of the rendered video frame (or pRect/outerPaneRect if lastExactBarRatio was locked to it)
    const pSizeKey = `${Math.round(pRect.width)}x${Math.round(pRect.height)}`;
    const outerSizeKey = `${Math.round(outerPaneRect.width)}x${Math.round(outerPaneRect.height)}`;
    const fbBox = (lastExactBarRatio && lastExactVideoSize === pSizeKey)
      ? pRect
      : ((lastExactBarRatio && lastExactVideoSize === outerSizeKey)
        ? outerPaneRect
        : ((pRect.width > vRect.width + 40) ? vRect : pRect));
    return {
      rect: {
        left: fbBox.left + 12,
        width: Math.max(70, fbBox.width - 24),
        top: fbBox.bottom - 18,
        height: 8
      },
      vRect,
      pRect: fbBox,
      isExact: false
    };
  }

  function getActiveOverlayRoot() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl.tagName !== 'IFRAME' && fsEl.tagName !== 'VIDEO') {
      return fsEl;
    }
    return document.body;
  }

  // Stop clicks/mousedowns and input keystrokes on our UI from bubbling to the webpage
  // Never block mouseup/pointerup on markersEl so the video player never gets stuck in timeline-scrubbing mode!
  function shieldElementEventsFromPage(el) {
    if (!el || el.dataset.vcShielded) return;
    el.dataset.vcShielded = '1';
    const isMarkers = el.id === 'vc-native-markers';
    const evList = isMarkers
      ? ['mousedown', 'pointerdown', 'click', 'dblclick', 'contextmenu']
      : ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick', 'contextmenu'];
    for (const evType of evList) {
      el.addEventListener(evType, (e) => {
        e.stopPropagation();
      }, false);
    }
    for (const keyEv of ['keydown', 'keyup', 'keypress']) {
      el.addEventListener(keyEv, (e) => {
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          e.stopPropagation();
        }
      }, false);
    }
  }

  // ==========================================================================
  // UI & CONTROLLER STATE
  // ==========================================================================
  let panelEl = null;
  let markersEl = null;
  let dragShieldEl = null;
  let videoHighlightEl = null;
  let cropOverlayEl = null;
  let flashOverlayEl = null;
  let flashHideTimer = null;
  let isOpen = false;
  let remoteOpen = false;
  let isAdvancedView = false;
  let activeIframeId = null;
  let activeVideo = null;
  const remoteFramesMap = new Map();
  let remoteIframeState = null;
  let lastVideoKey = '';
  let lastAutoFormatsKey = '';
  let isFetchingFormats = false;
  const formatsCache = new Map();
  const chaptersCache = new Map();
  const formatsTitleCache = new Map();
  let userManuallyAdjustedSliders = false;
  let draggingSlider = null;
  let draggingCrop = null;
  let lastInternalSeekAt = 0;

  let mode = 'full'; // 'full' | 'fragment' | 'screenshot'
  let startTime = 0;
  let endTime = 30;
  let videoDuration = 100;
  let isDurationLocked = false;
  let lockedDuration = 30;
  let selectedQuality = { height: 1080, audioOnly: false, container: 'mp4', label: '1080p (Full HD)' };
  let cropRect = { x: 0, y: 0, w: 1, h: 1 };
  let isCropEnabled = false;
  let remoteAudioOnly = false;
  let lastScreenshot = null;
  let isCapturingScreenshot = false;
  let preciseCut = true;
  let isDownloading = false;
  let isPreviewingLoop = false;
  let lastDownloadId = null;
  let lastSavedFilePath = null;
  let lastDownloadError = '';
  const DONATE_URL = 'https://www.donationalerts.com/r/yumarkady';

  function setStartAndEndFromStart(targetStart, minGap = 0.3) {
    if (isDurationLocked) {
      const dur = Math.max(0.1, Math.min(videoDuration, lockedDuration || (endTime - startTime) || 1));
      lockedDuration = dur;
      startTime = Math.max(0, Math.min(Math.max(0, videoDuration - dur), targetStart));
      endTime = Math.min(videoDuration, startTime + dur);
    } else {
      startTime = Math.max(0, Math.min(videoDuration - minGap, targetStart));
      if (startTime >= endTime - minGap * 0.5) {
        endTime = Math.min(videoDuration, startTime + Math.max(minGap, Math.min(5, videoDuration - startTime)));
      }
      lockedDuration = Math.max(0.1, endTime - startTime);
    }
  }

  function setStartAndEndFromEnd(targetEnd, minGap = 0.3) {
    if (isDurationLocked) {
      const dur = Math.max(0.1, Math.min(videoDuration, lockedDuration || (endTime - startTime) || 1));
      lockedDuration = dur;
      endTime = Math.min(videoDuration, Math.max(dur, targetEnd));
      startTime = Math.max(0, endTime - dur);
    } else {
      endTime = Math.min(videoDuration, Math.max(minGap, targetEnd));
      if (endTime <= startTime + minGap * 0.5) {
        startTime = Math.max(0, endTime - Math.max(minGap, Math.min(5, endTime)));
      }
      lockedDuration = Math.max(0.1, endTime - startTime);
    }
  }

  function byId(id) {
    if (panelEl) {
      const inPanel = panelEl.querySelector(`#${id}`);
      if (inPanel) return inPanel;
    }
    if (markersEl) {
      const inMarkers = markersEl.querySelector(`#${id}`);
      if (inMarkers) return inMarkers;
    }
    if (cropOverlayEl) {
      const inCrop = cropOverlayEl.querySelector(`#${id}`);
      if (inCrop) return inCrop;
    }
    if (flashOverlayEl) {
      const inFlash = flashOverlayEl.querySelector(`#${id}`);
      if (inFlash) return inFlash;
    }
    return document.getElementById(id);
  }

  function isCropActive(rect = cropRect) {
    if (!rect) return false;
    return rect.x > 0.004 || rect.y > 0.004 || rect.w < 0.996 || rect.h < 0.996;
  }

  function getActiveVideoDimensions() {
    const v = findLocalVideo();
    if (IS_TOP_WINDOW && shouldUseRemoteIframe(v)) {
      const rw = Number(remoteIframeState?.videoWidth) || 0;
      const rh = Number(remoteIframeState?.videoHeight) || 0;
      if (rw > 0 && rh > 0) return { vw: rw, vh: rh };
    }
    if (v && v.videoWidth > 0 && v.videoHeight > 0) {
      return { vw: v.videoWidth, vh: v.videoHeight };
    }
    const rw = Number(remoteIframeState?.videoWidth) || 0;
    const rh = Number(remoteIframeState?.videoHeight) || 0;
    if (rw > 0 && rh > 0) return { vw: rw, vh: rh };
    return { vw: 1920, vh: 1080 };
  }

  function getTargetBaseResolution() {
    const { vw, vh } = getActiveVideoDimensions();
    const fallbackH = availableQualities.find((q) => !q.audioOnly)?.height || 1080;
    const targetH = (!selectedQuality?.audioOnly && Number(selectedQuality?.height) > 0)
      ? Number(selectedQuality.height)
      : fallbackH;
    const snapEven = (n) => Math.max(16, Math.round(n / 2) * 2);
    if (vw >= vh) {
      const baseH = snapEven(targetH);
      const baseW = snapEven(baseH * (vw / Math.max(1, vh)));
      return { baseW, baseH };
    }
    const baseW = snapEven(targetH);
    const baseH = snapEven(baseW * (vh / Math.max(1, vw)));
    return { baseW, baseH };
  }

  function getVideoImageRect(videoEl, fastScroll = false) {
    if (!videoEl) return null;
    const pRoot = getPlayerContainer(videoEl);
    const visibleRect = getVisibleVideoRect(videoEl, pRoot, fastScroll);
    if (visibleRect.width < 40 || visibleRect.height < 40) return visibleRect;

    const raw = videoEl.getBoundingClientRect();
    let imgLeft = raw.left;
    let imgTop = raw.top;
    let imgRight = raw.right;
    let imgBottom = raw.bottom;

    if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0 && raw.width > 0 && raw.height > 0) {
      let fit = 'contain';
      try {
        fit = (window.getComputedStyle(videoEl).objectFit || 'contain').toLowerCase();
      } catch (_) {}

      if (fit === 'contain' || fit === 'scale-down') {
        const videoAspect = videoEl.videoWidth / videoEl.videoHeight;
        const elemAspect = raw.width / raw.height;
        if (elemAspect > videoAspect + 0.01) {
          const renderedW = raw.height * videoAspect;
          const padX = (raw.width - renderedW) / 2;
          imgLeft = raw.left + padX;
          imgRight = raw.right - padX;
        } else if (videoAspect > elemAspect + 0.01) {
          const renderedH = raw.width / videoAspect;
          const padY = (raw.height - renderedH) / 2;
          imgTop = raw.top + padY;
          imgBottom = raw.bottom - padY;
        }
      }
    }

    const left = Math.max(visibleRect.left, imgLeft);
    const top = Math.max(visibleRect.top, imgTop);
    const right = Math.min(visibleRect.right, imgRight);
    const bottom = Math.min(visibleRect.bottom, imgBottom);
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top)
    };
  }

  function findMatchingTopIframeRect(frameUrl) {
    if (!IS_TOP_WINDOW || !frameUrl) return null;
    try {
      const iframes = queryAllDeep('iframe');
      let ytId = '';
      const m = frameUrl.match(/youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{11})/i);
      if (m && m[1]) ytId = m[1];
      const baseFrameUrl = frameUrl.split('?')[0].split('#')[0];

      for (const ifr of iframes) {
        const src = ifr.src || ifr.getAttribute('src') || '';
        const host = (ifr.getRootNode && ifr.getRootNode().host) ? ifr.getRootNode().host : null;
        const hostHtml = host?.getAttribute?.('html') || '';
        const matched =
          (ytId && (src.includes(ytId) || hostHtml.includes(ytId))) ||
          (src && (src === frameUrl || src.startsWith(baseFrameUrl)));
        if (matched) {
          const r = ifr.getBoundingClientRect();
          if (r.width >= 100 && r.height >= 80) {
            return r;
          }
        }
      }
    } catch (_) {}
    return null;
  }

  function pickBestRemoteIframeState() {
    const now = Date.now();
    let best = null;
    let bestScore = -1;
    const vpCenterY = window.innerHeight / 2;

    for (const [fId, st] of remoteFramesMap.entries()) {
      if (now - st.updatedAt > 2800) {
        remoteFramesMap.delete(fId);
        continue;
      }
      if (st.isAd || (st.frameUrl && isAdStreamUrl(st.frameUrl)) || (st.videoSrc && isAdStreamUrl(st.videoSrc))) {
        continue;
      }
      if (typeof st.topViewportRatio === 'number' && st.topViewportRatio < 0.15) {
        continue;
      }
      const topRect = findMatchingTopIframeRect(st.frameUrl);
      if (topRect) {
        if (topRect.bottom < 40 || topRect.top > window.innerHeight - 40 || topRect.width < 130 || topRect.height < 100) {
          continue;
        }
        st.topRect = {
          left: topRect.left,
          top: topRect.top,
          right: topRect.right,
          bottom: topRect.bottom,
          width: topRect.width,
          height: topRect.height
        };
      } else {
        st.topRect = null;
      }

      const area = topRect ? (topRect.width * topRect.height) : (Number(st.videoArea) || 0);
      const adMult = st.isAd || (st.videoSrc && isAdStreamUrl(st.videoSrc)) ? 0.01 : 1.0;
      const playMult = st.playing ? 15.0 : 1.0;
      const recentMult = (st.lastInteractedAt && now - st.lastInteractedAt < 30000) ? 6.0 : 1.0;
      const visMult = typeof st.topViewportRatio === 'number' ? Math.max(0.2, st.topViewportRatio) : 1.0;
      let centerMult = 1.0;
      if (topRect) {
        const cY = topRect.top + topRect.height / 2;
        const normDist = Math.abs(cY - vpCenterY) / Math.max(1, window.innerHeight);
        centerMult = Math.max(0.25, 1.35 - normDist);
      }
      const score = area * adMult * playMult * recentMult * visMult * centerMult;
      if (score > bestScore) {
        best = st;
        bestScore = score;
      }
    }
    remoteIframeState = best;
    return best;
  }

  function shouldUseRemoteIframe(localVideoEl) {
    if (!IS_TOP_WINDOW) return false;
    const rem = pickBestRemoteIframeState();
    if (!rem) return false;
    if (rem.isAd || (rem.frameUrl && isAdStreamUrl(rem.frameUrl)) || (rem.videoSrc && isAdStreamUrl(rem.videoSrc))) {
      return false;
    }
    if (!localVideoEl) return true;

    const pRoot = getPlayerContainer(localVideoEl);
    const lRect = getVisibleVideoRect(localVideoEl, pRoot);
    const localArea = lRect.width * lRect.height;
    const remArea = rem.topRect ? (rem.topRect.width * rem.topRect.height) : (rem.videoArea || 0);

    // If the main page already has a prominent primary <video> player, never allow a smaller sidebar/banner iframe
    // (e.g. autoplaying webcam ad banners on video sites) to hijack focus from the main video!
    const localIsPrimary = lRect.width >= 320 && lRect.height >= 180;
    if (localIsPrimary && remArea > 0 && remArea < localArea * 0.55) {
      return false;
    }

    const localPlaying = Boolean(!localVideoEl.paused && !localVideoEl.ended);
    const remPlaying = Boolean(rem.playing);
    if (localPlaying && !remPlaying) return false;
    if (remPlaying && !localPlaying) return true;

    const now = Date.now();
    const localInteracted = (localVideoEl === lastUserInteractedVideo && now - lastUserInteractedAt < 60000) ? lastUserInteractedAt : 0;
    const remInteracted = (rem.lastInteractedAt && now - rem.lastInteractedAt < 60000) ? rem.lastInteractedAt : 0;
    if (localInteracted > remInteracted + 500) return false;
    if (remInteracted > localInteracted + 500) return true;

    return remArea >= localArea * 0.75;
  }

  // Safely seek <video> without ever hitting the very end (prevents triggering 'ended' event which closes video or autoplays next video!)
  function applySafeSeekToVideoElement(v, targetSec) {
    if (!v) return;
    lastInternalSeekAt = Date.now();
    const rawDur = (Number.isFinite(v.duration) && v.duration > 0) ? v.duration : videoDuration;
    const endMargin = rawDur <= 60 ? 0.35 : 1.5;
    const maxSafeSeek = Math.max(0, rawDur - endMargin);
    const safeSec = Math.max(0, Math.min(targetSec, maxSafeSeek));
    if (targetSec >= maxSafeSeek && !v.paused) {
      try { v.pause(); } catch (_) {}
    }
    try { v.currentTime = safeSec; } catch (_) {}
  }

  let lastSeekSentAt = 0;
  let pendingSeekTimer = null;

  function seekActivePlayer(targetSec, immediate = false) {
    const doSeek = () => {
      lastSeekSentAt = Date.now();
      const v = findLocalVideo();
      if (IS_TOP_WINDOW && shouldUseRemoteIframe(v)) {
        relayToTab({ type: 'VC_IFRAME_CMD', cmd: 'seek', time: targetSec });
      } else if (v) {
        applySafeSeekToVideoElement(v, targetSec);
      } else if (IS_TOP_WINDOW) {
        relayToTab({ type: 'VC_IFRAME_CMD', cmd: 'seek', time: targetSec });
      }
    };

    if (pendingSeekTimer) {
      clearTimeout(pendingSeekTimer);
      pendingSeekTimer = null;
    }

    const elapsed = Date.now() - lastSeekSentAt;
    if (immediate || elapsed >= 160) {
      doSeek();
    } else {
      pendingSeekTimer = setTimeout(doSeek, 160 - elapsed);
    }
  }

  const DEFAULT_QUALITIES = [
    { height: 1080, audioOnly: false, container: 'mp4', label: '1080p (Full HD)' },
    { height: 720,  audioOnly: false, container: 'mp4', label: '720p (HD)' },
    { height: 480,  audioOnly: false, container: 'mp4', label: '480p' },
    { height: 360,  audioOnly: false, container: 'mp4', label: '360p' },
    { height: 240,  audioOnly: false, container: 'mp4', label: '240p' },
    { height: 144,  audioOnly: false, container: 'mp4', label: '144p' },
    { height: 0,    audioOnly: true,  container: 'mp3', label: '🎵 Audio Only' }
  ];
  let availableQualities = [...DEFAULT_QUALITIES];

  document.addEventListener('fullscreenchange', () => {
    if (!isContextValid()) return;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!IS_TOP_WINDOW && !fsEl && isOpen) {
      isOpen = false;
      if (panelEl) panelEl.classList.add('vc-hidden');
    }
    lastExactBarRatio = null;
    ensureMountedInOverlayRoot();
    mountMarkersOnProgressBar();
  });

  function promotePanelToTopLayer(el) {
    if (!el || !el.isConnected) return false;
    try {
      if (el.getAttribute('popover') !== 'manual') {
        el.setAttribute('popover', 'manual');
      }
      if (typeof el.showPopover === 'function' && !el.matches(':popover-open')) {
        el.showPopover();
        if (el !== panelEl && panelEl && isOpen && !panelEl.classList.contains('vc-hidden')) {
          try {
            if (typeof panelEl.hidePopover === 'function') panelEl.hidePopover();
            if (typeof panelEl.showPopover === 'function') panelEl.showPopover();
          } catch (_) {}
        }
        return true;
      }
    } catch (_) {}
    return false;
  }

  function stripPopoverIfPresent(el) {
    if (!el) return;
    try {
      if (el.hasAttribute('popover')) {
        if (typeof el.hidePopover === 'function' && el.matches?.(':popover-open')) {
          try { el.hidePopover(); } catch (_) {}
        }
        el.removeAttribute('popover');
      }
    } catch (_) {}
  }

  function setBoxBoundsImportant(el, left, top, width, height) {
    if (!el) return;
    el.style.setProperty('left', `${left}px`, 'important');
    el.style.setProperty('top', `${top}px`, 'important');
    el.style.setProperty('width', `${width}px`, 'important');
    el.style.setProperty('height', `${height}px`, 'important');
    el.style.setProperty('right', 'auto', 'important');
    el.style.setProperty('bottom', 'auto', 'important');
    el.style.setProperty('margin', '0', 'important');
  }

  function ensureMountedInOverlayRoot() {
    const root = getActiveOverlayRoot();
    if (!root) return;
    if (panelEl && panelEl.parentElement !== root) {
      root.appendChild(panelEl);
    }
    if (markersEl && markersEl.parentElement !== root) {
      root.appendChild(markersEl);
    }
    if (dragShieldEl && dragShieldEl.parentElement !== root) {
      root.appendChild(dragShieldEl);
    }
    if (videoHighlightEl && videoHighlightEl.parentElement !== root) {
      root.appendChild(videoHighlightEl);
    }
    if (cropOverlayEl && cropOverlayEl.parentElement !== root) {
      root.appendChild(cropOverlayEl);
    }
    if (flashOverlayEl && flashOverlayEl.parentElement !== root) {
      root.appendChild(flashOverlayEl);
    }

    stripPopoverIfPresent(videoHighlightEl);
    stripPopoverIfPresent(cropOverlayEl);
    stripPopoverIfPresent(flashOverlayEl);
    stripPopoverIfPresent(markersEl);
    stripPopoverIfPresent(dragShieldEl);

    // Keep #vc-clipper-panel in Chrome's #top-layer and above any newly opened modal/dialog (e.g. ya.ru Rhythms modal)
    if (panelEl && isOpen && !panelEl.classList.contains('vc-hidden')) {
      promotePanelToTopLayer(panelEl);
      const r = panelEl.getBoundingClientRect();
      if (r.width > 40 && r.height > 40) {
        const checkX = Math.min(window.innerWidth - 10, Math.max(10, Math.round(r.left + r.width / 2)));
        const checkY = Math.min(window.innerHeight - 10, Math.max(10, Math.round(r.top + 22)));
        const topEl = document.elementFromPoint(checkX, checkY);
        if (topEl && topEl !== panelEl && !panelEl.contains(topEl) && topEl !== dragShieldEl) {
          if (root.lastElementChild !== panelEl) {
            root.appendChild(panelEl);
          }
          try {
            if (typeof panelEl.hidePopover === 'function') panelEl.hidePopover();
            if (typeof panelEl.showPopover === 'function') panelEl.showPopover();
          } catch (_) {}
        }
      }
    }
  }

  function ensureMarkersOnly() {
    if (markersEl && dragShieldEl && videoHighlightEl && cropOverlayEl && flashOverlayEl) {
      ensureMountedInOverlayRoot();
      return;
    }
    const root = getActiveOverlayRoot();
    if (!root) return;

    root.querySelectorAll('#vc-native-markers, #vc-drag-shield, #vc-video-highlight, #vc-crop-overlay, #vc-flash-overlay').forEach((el) => el.remove());

    dragShieldEl = document.createElement('div');
    dragShieldEl.id = 'vc-drag-shield';
    dragShieldEl.className = 'vc-hidden';
    root.appendChild(dragShieldEl);
    shieldElementEventsFromPage(dragShieldEl);

    videoHighlightEl = document.createElement('div');
    videoHighlightEl.id = 'vc-video-highlight';
    videoHighlightEl.className = 'vc-hidden';
    root.appendChild(videoHighlightEl);

    cropOverlayEl = document.createElement('div');
    cropOverlayEl.id = 'vc-crop-overlay';
    cropOverlayEl.className = 'vc-hidden';
    cropOverlayEl.innerHTML = `
      <div class="vc-crop-mask" data-mask="top"></div>
      <div class="vc-crop-mask" data-mask="bottom"></div>
      <div class="vc-crop-mask" data-mask="left"></div>
      <div class="vc-crop-mask" data-mask="right"></div>
      <div class="vc-crop-box" id="vc-crop-box">
        <div class="vc-crop-edge vc-crop-edge-n" data-crop-dir="n"></div>
        <div class="vc-crop-edge vc-crop-edge-s" data-crop-dir="s"></div>
        <div class="vc-crop-edge vc-crop-edge-w" data-crop-dir="w"></div>
        <div class="vc-crop-edge vc-crop-edge-e" data-crop-dir="e"></div>
        <div class="vc-crop-corner vc-crop-corner-nw" data-crop-dir="nw"></div>
        <div class="vc-crop-corner vc-crop-corner-ne" data-crop-dir="ne"></div>
        <div class="vc-crop-corner vc-crop-corner-sw" data-crop-dir="sw"></div>
        <div class="vc-crop-corner vc-crop-corner-se" data-crop-dir="se"></div>
      </div>
    `;
    root.appendChild(cropOverlayEl);

    flashOverlayEl = document.createElement('div');
    flashOverlayEl.id = 'vc-flash-overlay';
    flashOverlayEl.className = 'vc-hidden';
    flashOverlayEl.innerHTML = `
      <div class="vc-flash-white" id="vc-flash-white"></div>
      <div class="vc-flash-toast" id="vc-flash-toast">📸 Screenshot copied to clipboard</div>
    `;
    root.appendChild(flashOverlayEl);

    markersEl = document.createElement('div');
    markersEl.id = 'vc-native-markers';
    markersEl.className = 'vc-hidden vc-fallback-fixed';
    markersEl.innerHTML = `
      <div class="vc-track-selection" id="vc-track-selection"></div>
      <div class="vc-slider-handle vc-handle-start" id="vc-handle-start" title="Start of fragment (drag along timeline)">
        <span>S</span>
        <div class="vc-handle-tooltip" id="vc-tooltip-start">00:00:00</div>
      </div>
      <div class="vc-slider-handle vc-handle-end" id="vc-handle-end" title="End of fragment (drag along timeline)">
        <span>E</span>
        <div class="vc-handle-tooltip" id="vc-tooltip-end">00:30:00</div>
      </div>
    `;
    root.appendChild(markersEl);
    shieldElementEventsFromPage(markersEl);

    bindSliderDragEvents();
    bindCropDragEvents();
  }

  function updateCropBoxDOM() {
    if (!cropOverlayEl) return;
    const box = cropOverlayEl.querySelector('#vc-crop-box');
    const mTop = cropOverlayEl.querySelector('[data-mask="top"]');
    const mBottom = cropOverlayEl.querySelector('[data-mask="bottom"]');
    const mLeft = cropOverlayEl.querySelector('[data-mask="left"]');
    const mRight = cropOverlayEl.querySelector('[data-mask="right"]');
    if (!box) return;

    const x = Math.max(0, Math.min(0.95, Number(cropRect.x) || 0));
    const y = Math.max(0, Math.min(0.95, Number(cropRect.y) || 0));
    const w = Math.max(0.05, Math.min(1 - x, Number(cropRect.w) || 1));
    const h = Math.max(0.05, Math.min(1 - y, Number(cropRect.h) || 1));
    cropRect = { x, y, w, h };

    const active = isCropActive(cropRect);
    box.style.left = `${x * 100}%`;
    box.style.top = `${y * 100}%`;
    box.style.width = `${w * 100}%`;
    box.style.height = `${h * 100}%`;
    box.classList.toggle('vc-crop-movable', active);

    const maskOp = active ? '1' : '0';
    if (mTop) {
      mTop.style.left = '0%';
      mTop.style.top = '0%';
      mTop.style.width = '100%';
      mTop.style.height = `${y * 100}%`;
      mTop.style.opacity = maskOp;
    }
    if (mBottom) {
      mBottom.style.left = '0%';
      mBottom.style.top = `${(y + h) * 100}%`;
      mBottom.style.width = '100%';
      mBottom.style.height = `${Math.max(0, 1 - y - h) * 100}%`;
      mBottom.style.opacity = maskOp;
    }
    if (mLeft) {
      mLeft.style.left = '0%';
      mLeft.style.top = `${y * 100}%`;
      mLeft.style.width = `${x * 100}%`;
      mLeft.style.height = `${h * 100}%`;
      mLeft.style.opacity = maskOp;
    }
    if (mRight) {
      mRight.style.left = `${(x + w) * 100}%`;
      mRight.style.top = `${y * 100}%`;
      mRight.style.width = `${Math.max(0, 1 - x - w) * 100}%`;
      mRight.style.height = `${h * 100}%`;
      mRight.style.opacity = maskOp;
    }
  }

  function syncCropInputsUI() {
    const row = byId('vc-crop-size-row');
    const toggleBtn = byId('vc-crop-toggle-btn');
    const inputsWrap = byId('vc-crop-inputs-wrap');
    const inW = byId('vc-crop-width');
    const inH = byId('vc-crop-height');
    const resetBtn = byId('vc-crop-reset');

    const showRow = Boolean(mode === 'fragment' && !selectedQuality?.audioOnly);
    const showInputs = Boolean(showRow && isCropEnabled);
    if (row) {
      row.classList.toggle('vc-hidden', !showRow);
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle('vc-crop-on', Boolean(isCropEnabled));
      toggleBtn.title = isCropEnabled ? 'Disable area crop frame' : 'Enable interactive area crop frame on video';
    }
    if (inputsWrap) {
      inputsWrap.classList.toggle('vc-hidden', !showInputs);
    }

    const { baseW, baseH } = getTargetBaseResolution();
    const curW = Math.max(16, Math.min(baseW, Math.round((baseW * cropRect.w) / 2) * 2));
    const curH = Math.max(16, Math.min(baseH, Math.round((baseH * cropRect.h) / 2) * 2));

    if (inW && document.activeElement !== inW) {
      inW.max = String(baseW);
      inW.value = String(curW);
    }
    if (inH && document.activeElement !== inH) {
      inH.max = String(baseH);
      inH.value = String(curH);
    }
    if (resetBtn) {
      resetBtn.classList.toggle('vc-crop-active', isCropActive());
    }
  }

  function resetCropRect(shouldBroadcast = true) {
    cropRect = { x: 0, y: 0, w: 1, h: 1 };
    updateCropBoxDOM();
    syncCropInputsUI();
    if (shouldBroadcast) {
      if (!IS_TOP_WINDOW) {
        relayToTab({ type: 'VC_CROP_MOVED_FROM_IFRAME', cropRect: { ...cropRect } });
      } else {
        broadcastStateToFrames();
      }
    }
  }

  function bindCropDragEvents() {
    if (!cropOverlayEl || cropOverlayEl.dataset.vcCropBound) return;
    cropOverlayEl.dataset.vcCropBound = '1';

    let activePointerId = null;
    let captureTarget = null;
    const MIN_CROP = 0.05;
    const EDGE_SNAP = 0.008;

    const finishCropDrag = () => {
      if (!draggingCrop) return;
      const wasMoveTap = draggingCrop.dir === 'move' && !draggingCrop.moved;
      draggingCrop = null;
      if (activePointerId !== null && captureTarget) {
        try { captureTarget.releasePointerCapture(activePointerId); } catch (_) {}
      }
      activePointerId = null;
      captureTarget = null;
      if (dragShieldEl) dragShieldEl.classList.add('vc-hidden');

      if (wasMoveTap) {
        const v = activeVideo || findLocalVideo();
        if (v) {
          try {
            if (v.paused) v.play().catch(() => {});
            else v.pause();
          } catch (_) {}
        }
      }
    };

    cropOverlayEl.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const handle = e.target.closest('[data-crop-dir]');
      const box = e.target.closest('#vc-crop-box');
      let dir = handle?.dataset?.cropDir || '';
      if (!dir && box && box.classList.contains('vc-crop-movable')) {
        dir = 'move';
      }
      if (!dir) return;

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const overlayRect = cropOverlayEl.getBoundingClientRect();
      if (overlayRect.width < 20 || overlayRect.height < 20) return;

      draggingCrop = {
        dir,
        startX: e.clientX,
        startY: e.clientY,
        startRect: { ...cropRect },
        overlayRect,
        moved: false
      };

      if (dragShieldEl) dragShieldEl.classList.remove('vc-hidden');
      captureTarget = handle || box;
      if (e.pointerId !== undefined && captureTarget) {
        activePointerId = e.pointerId;
        try { captureTarget.setPointerCapture(e.pointerId); } catch (_) {}
      }
    }, true);

    cropOverlayEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-crop-dir], #vc-crop-box.vc-crop-movable')) {
        e.stopPropagation();
        e.preventDefault();
      }
    }, true);

    window.addEventListener('pointermove', (e) => {
      if (!draggingCrop) return;
      if (typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
        finishCropDrag();
        return;
      }
      const { dir, startX, startY, startRect, overlayRect } = draggingCrop;
      if (!draggingCrop.moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 3) {
        draggingCrop.moved = true;
      }
      if (!draggingCrop.moved) return;

      const dx = (e.clientX - startX) / overlayRect.width;
      const dy = (e.clientY - startY) / overlayRect.height;

      let left = startRect.x;
      let top = startRect.y;
      let right = startRect.x + startRect.w;
      let bottom = startRect.y + startRect.h;

      if (dir === 'move') {
        const w = startRect.w;
        const h = startRect.h;
        left = Math.max(0, Math.min(1 - w, startRect.x + dx));
        top = Math.max(0, Math.min(1 - h, startRect.y + dy));
        right = left + w;
        bottom = top + h;
      } else {
        if (dir.includes('w')) {
          left = Math.max(0, Math.min(right - MIN_CROP, startRect.x + dx));
          if (left < EDGE_SNAP) left = 0;
        }
        if (dir.includes('e')) {
          right = Math.min(1, Math.max(left + MIN_CROP, startRect.x + startRect.w + dx));
          if (right > 1 - EDGE_SNAP) right = 1;
        }
        if (dir.includes('n')) {
          top = Math.max(0, Math.min(bottom - MIN_CROP, startRect.y + dy));
          if (top < EDGE_SNAP) top = 0;
        }
        if (dir.includes('s')) {
          bottom = Math.min(1, Math.max(top + MIN_CROP, startRect.y + startRect.h + dy));
          if (bottom > 1 - EDGE_SNAP) bottom = 1;
        }
      }

      cropRect = {
        x: left,
        y: top,
        w: Math.max(MIN_CROP, right - left),
        h: Math.max(MIN_CROP, bottom - top)
      };

      updateCropBoxDOM();
      syncCropInputsUI();

      if (!IS_TOP_WINDOW) {
        relayToTab({ type: 'VC_CROP_MOVED_FROM_IFRAME', cropRect: { ...cropRect } });
      } else {
        broadcastStateToFrames();
      }
    }, true);

    window.addEventListener('pointerup', finishCropDrag, true);
    window.addEventListener('pointercancel', finishCropDrag, true);
    window.addEventListener('blur', finishCropDrag);
  }

  function triggerCameraFlash(toastText = '📸 Screenshot copied to clipboard') {
    const localV = findLocalVideo();
    if (IS_TOP_WINDOW && shouldUseRemoteIframe(localV)) {
      const tr = findMatchingTopIframeRect(remoteIframeState?.frameUrl) || remoteIframeState?.topRect;
      if (tr && tr.width >= 40 && tr.height >= 40) {
        ensureMarkersOnly();
        if (flashOverlayEl) positionFlashOverlay(tr, toastText);
      } else {
        relayToTab({ type: 'VC_IFRAME_CMD', cmd: 'flash', toastText });
      }
      return;
    }

    const v = activeVideo || localV;
    ensureMarkersOnly();
    if (!flashOverlayEl) return;
    const rect = v ? (getVideoImageRect(v) || v.getBoundingClientRect()) : {
      left: 0,
      top: 0,
      width: window.innerWidth,
      height: window.innerHeight
    };
    if (!rect || rect.width < 40 || rect.height < 40) return;
    positionFlashOverlay(rect, toastText);
  }

  function positionFlashOverlay(rect, toastText) {
    if (!flashOverlayEl) return;
    if (flashHideTimer) {
      clearTimeout(flashHideTimer);
      flashHideTimer = null;
    }
    ensureMountedInOverlayRoot();
    flashOverlayEl.classList.remove('vc-hidden');
    stripPopoverIfPresent(flashOverlayEl);
    setBoxBoundsImportant(flashOverlayEl, rect.left, rect.top, rect.width, rect.height);

    const actualRect = flashOverlayEl.getBoundingClientRect();
    if (actualRect.width > 0 && Math.abs(actualRect.width - rect.width) > 2) {
      const zoomScale = actualRect.width / rect.width;
      if (zoomScale > 0.25 && zoomScale < 4 && Math.abs(zoomScale - 1) > 0.01) {
        setBoxBoundsImportant(
          flashOverlayEl,
          rect.left / zoomScale,
          rect.top / zoomScale,
          rect.width / zoomScale,
          rect.height / zoomScale
        );
      }
    }

    const whiteEl = flashOverlayEl.querySelector('#vc-flash-white');
    const toastEl = flashOverlayEl.querySelector('#vc-flash-toast');
    if (toastEl) {
      toastEl.textContent = toastText || '📸 Screenshot copied to clipboard';
      toastEl.classList.remove('vc-toast-show');
    }
    if (whiteEl) {
      whiteEl.classList.remove('vc-flashing');
    }
    void flashOverlayEl.offsetWidth;
    if (whiteEl) whiteEl.classList.add('vc-flashing');
    if (toastEl) toastEl.classList.add('vc-toast-show');

    flashHideTimer = setTimeout(() => {
      flashHideTimer = null;
      if (flashOverlayEl) flashOverlayEl.classList.add('vc-hidden');
    }, 2000);
  }

  function captureLocalCanvasPng(videoEl, targetHeight) {
    if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) return null;
    try {
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const nativeShort = Math.min(vw, vh);
      let outW = vw;
      let outH = vh;
      if (targetHeight > 0 && targetHeight < nativeShort) {
        const scale = targetHeight / nativeShort;
        outW = Math.max(16, Math.round((vw * scale) / 2) * 2);
        outH = Math.max(16, Math.round((vh * scale) / 2) * 2);
      }
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(videoEl, 0, 0, outW, outH);
      return canvas.toDataURL('image/png');
    } catch (_) {
      return null;
    }
  }

  async function copyDataUrlToClipboard(dataUrl) {
    if (!dataUrl) return false;
    try {
      if (navigator.clipboard && typeof window.ClipboardItem === 'function') {
        const resp = await fetch(dataUrl);
        const blob = await resp.blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        return true;
      }
    } catch (_) {}
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'COPY_IMAGE_CLIPBOARD',
        base64Png: dataUrl
      });
      return Boolean(res?.ok);
    } catch (_) {
      return false;
    }
  }

  async function captureScreenshotForCurrentVideo() {
    if (isCapturingScreenshot) return lastScreenshot;
    const progBox = byId('vc-progress-box');
    const progFill = byId('vc-progress-fill');
    const progStatus = byId('vc-progress-status');
    const revealBtn = byId('vc-reveal-btn');
    const cancelBtn = byId('vc-cancel-btn');
    const progActions = byId('vc-progress-actions');

    if (!hasActiveVideoOnPage()) {
      progBox?.classList.remove('vc-hidden');
      if (progFill) progFill.style.width = '0%';
      if (progStatus) progStatus.textContent = '❌ No active video found on this page';
      return null;
    }

    if (selectedQuality?.audioOnly) {
      const firstVid = availableQualities.find((q) => !q.audioOnly);
      if (firstVid) selectedQuality = firstVid;
      renderQualities(true);
      updateDownloadButtonLabel();
    }

    isCapturingScreenshot = true;
    const v = findLocalVideo();
    const useRemote = shouldUseRemoteIframe(v);
    const targetH = Number(selectedQuality?.height) || 1080;
    const curTime = getCurrentPlayerTime();
    const videoKey = getVideoIdentityKey(v, useRemote);
    const nativeShort = (!useRemote && v && v.videoWidth > 0 && v.videoHeight > 0)
      ? Math.min(v.videoWidth, v.videoHeight)
      : 0;

    revealBtn?.classList.add('vc-hidden');
    cancelBtn?.classList.add('vc-hidden');
    progActions?.classList.add('vc-hidden');

    try {
      // Fast instant 0ms path via <canvas> when local <video> already plays at >= selected quality
      if (!useRemote && v && nativeShort > 0 && targetH <= nativeShort + 2) {
        const dataUrl = captureLocalCanvasPng(v, targetH);
        if (dataUrl) {
          const copied = await copyDataUrlToClipboard(dataUrl);
          triggerCameraFlash(copied ? '📸 Screenshot copied to clipboard' : '📸 Screenshot captured');
          lastScreenshot = {
            base64Png: dataUrl,
            cachedFilePath: '',
            height: targetH,
            time: curTime,
            videoKey
          };
          progBox?.classList.remove('vc-hidden');
          if (progFill) progFill.style.width = '100%';
          if (progStatus) {
            progStatus.textContent = copied
              ? `✅ Screenshot (${targetH}p) copied to clipboard`
              : `✅ Screenshot (${targetH}p) ready — click Download to save`;
          }
          return lastScreenshot;
        }
      }

      // High-quality / CORS-protected / remote-iframe path via native helper (yt-dlp + ffmpeg)
      progBox?.classList.remove('vc-hidden');
      if (progFill) progFill.style.width = '35%';
      if (progStatus) progStatus.textContent = `⏳ Capturing ${targetH}p screenshot...`;

      const res = await chrome.runtime.sendMessage({
        type: 'CAPTURE_SCREENSHOT',
        url: getCleanVideoUrl(),
        videoSrc: selectedQuality?.streamUrl || getDirectVideoSrc(v) || remoteIframeState?.videoSrc || '',
        extraStreams: collectAllKnownStreams(),
        userAgent: navigator.userAgent,
        height: targetH,
        currentTime: curTime,
        title: getVideoTitle()
      });

      if (res?.ok && res.cachedFilePath) {
        triggerCameraFlash('📸 Screenshot copied to clipboard');
        lastScreenshot = {
          base64Png: '',
          cachedFilePath: res.cachedFilePath,
          height: targetH,
          time: curTime,
          videoKey
        };
        if (progFill) progFill.style.width = '100%';
        if (progStatus) progStatus.textContent = `✅ Screenshot (${targetH}p) copied to clipboard`;
        return lastScreenshot;
      }

      // Emergency local canvas fallback if backend failed (e.g. offline/network timeout)
      if (!useRemote && v && nativeShort > 0) {
        const fallbackUrl = captureLocalCanvasPng(v, nativeShort);
        if (fallbackUrl) {
          const copied = await copyDataUrlToClipboard(fallbackUrl);
          triggerCameraFlash(copied ? '📸 Screenshot copied to clipboard' : '📸 Screenshot captured');
          lastScreenshot = {
            base64Png: fallbackUrl,
            cachedFilePath: '',
            height: nativeShort,
            time: curTime,
            videoKey
          };
          if (progFill) progFill.style.width = '100%';
          if (progStatus) progStatus.textContent = `✅ Screenshot (${nativeShort}p) copied to clipboard`;
          return lastScreenshot;
        }
      }

      throw new Error(res?.error || 'Failed to capture screenshot');
    } catch (err) {
      lastDownloadError = err?.message || 'Failed to capture screenshot';
      progBox?.classList.remove('vc-hidden');
      if (progFill) progFill.style.width = '0%';
      if (progStatus) progStatus.textContent = `❌ Error: ${lastDownloadError}`;
      byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
      return null;
    } finally {
      isCapturingScreenshot = false;
    }
  }

  function bindSliderDragEvents() {
    const handleStart = byId('vc-handle-start');
    const handleEnd = byId('vc-handle-end');
    if (!handleStart || !handleEnd || handleStart.dataset.vcBound) return;
    handleStart.dataset.vcBound = '1';

    let activePointerId = null;

    const updateSliderFromClientX = (clientX, which, isFinal = false) => {
      if (!markersEl) return;
      const rect = markersEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const targetSec = clientXToTimelineTime(clientX, rect);

      if (which === 'start') {
        setStartAndEndFromStart(targetSec, 0.5);
        seekActivePlayer(startTime, isFinal);
      } else if (which === 'end') {
        setStartAndEndFromEnd(targetSec, 0.5);
        seekActivePlayer(endTime, isFinal);
      }
      syncSlidersUI();

      if (!IS_TOP_WINDOW) {
        relayToTab({
          type: 'VC_SLIDER_MOVED_FROM_IFRAME',
          startTime,
          endTime,
          videoDuration
        });
      } else {
        broadcastStateToFrames();
      }
    };

    const stopDragging = (e) => {
      if (!draggingSlider) return;
      if (e) {
        updateSliderFromClientX(e.clientX, draggingSlider, true);
      }
      if (activePointerId !== null) {
        try { handleStart.releasePointerCapture(activePointerId); } catch (_) {}
        try { handleEnd.releasePointerCapture(activePointerId); } catch (_) {}
        activePointerId = null;
      }
      draggingSlider = null;
      handleStart.classList.remove('vc-dragging');
      handleEnd.classList.remove('vc-dragging');
      if (dragShieldEl) dragShieldEl.classList.add('vc-hidden');
    };

    const startDragHandle = (which, handleEl) => (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.stopPropagation();
      e.stopImmediatePropagation();
      e.preventDefault();
      userManuallyAdjustedSliders = true;
      draggingSlider = which;
      handleEl.classList.add('vc-dragging');
      if (dragShieldEl) dragShieldEl.classList.remove('vc-hidden');
      if (e.pointerId !== undefined) {
        activePointerId = e.pointerId;
        try { handleEl.setPointerCapture(e.pointerId); } catch (_) {}
      }
    };

    const swallowClick = (e) => {
      e.stopPropagation();
      e.stopImmediatePropagation();
      e.preventDefault();
    };

    handleStart.addEventListener('pointerdown', startDragHandle('start', handleStart), true);
    handleStart.addEventListener('click', swallowClick, true);

    handleEnd.addEventListener('pointerdown', startDragHandle('end', handleEnd), true);
    handleEnd.addEventListener('click', swallowClick, true);

    window.addEventListener('pointermove', (e) => {
      if (!draggingSlider) return;
      if (typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
        stopDragging(e);
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      updateSliderFromClientX(e.clientX, draggingSlider, false);
    }, true);

    window.addEventListener('pointerup', stopDragging, true);
    window.addEventListener('pointercancel', stopDragging, true);
    window.addEventListener('blur', () => stopDragging(null));
  }

  // ==========================================================================
  // IFRAME REPORTER (runs in child iframes to sync with Top Window)
  // ==========================================================================
  if (!IS_TOP_WINDOW) {
    let lastIdleTickAt = 0;
    let myTopViewportRatio = 1.0;
    try {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            myTopViewportRatio = entry.intersectionRatio;
          }
        },
        { root: null, threshold: [0, 0.05, 0.15, 0.3, 0.5, 0.75, 1.0] }
      );
      if (document.documentElement) io.observe(document.documentElement);
    } catch (_) {}

    const iframeTimer = setInterval(() => {
      if (!isContextValid()) {
        clearInterval(iframeTimer);
        return;
      }
      const now = Date.now();
      // Never report video streams or focus from known ad/webcam banner iframes
      if (isAdStreamUrl(window.location.href)) return;
      // Throttle background polling when panel is closed to save CPU
      if (!remoteOpen && !isOpen && now - lastIdleTickAt < 1200) {
        return;
      }
      lastIdleTickAt = now;

      const v = findLocalVideo();
      const perfStreams = getPerformanceStreams();
      const vSrc = getDirectVideoSrc(v);
      if (vSrc) perfStreams.unshift(vSrc);

      if (perfStreams.length > 0 || v) {
        chrome.runtime.sendMessage({
          type: 'REPORT_FRAME_STREAMS',
          streams: perfStreams,
          frameUrl: window.location.href
        }).catch(() => {});
      }

      if (v && myTopViewportRatio >= 0.1) {
        const pRoot = getPlayerContainer(v);
        const vRect = getVisibleVideoRect(v, pRoot);
        const dur = detectFallbackDurationFromDOM(v);
        if (dur > 0 && !isLikelyAdOrPreviewVideo(v)) {
          if (Math.abs(dur - videoDuration) > 1) {
            videoDuration = dur;
            if (endTime > videoDuration || endTime === 30) {
              endTime = Math.min(videoDuration, startTime + Math.min(60, videoDuration - startTime));
            }
          }
        }

        if (isPreviewingLoop && v.currentTime >= endTime) {
          v.pause();
          isPreviewingLoop = false;
          relayToTab({ type: 'VC_PREVIEW_ENDED_FROM_IFRAME' });
        }

        relayToTab({
          type: 'VC_IFRAME_VIDEO_STATE',
          frameUrl: window.location.href,
          videoSrc: vSrc,
          videoHeight: v.videoHeight || 0,
          videoWidth: v.videoWidth || 0,
          streams: perfStreams,
          duration: dur || 0,
          currentTime: Number.isFinite(v.currentTime) ? v.currentTime : 0,
          videoArea: Math.round(vRect.width * vRect.height),
          playing: Boolean(!v.paused && !v.ended && v.readyState >= 2),
          lastInteractedAt: lastUserInteractedAt || 0,
          topViewportRatio: myTopViewportRatio,
          ytQualities: getYouTubePlayerDomQualities(),
          isAd: isLikelyAdOrPreviewVideo(v)
        });

        const isAllowedFrame = (activeIframeId === null || myFrameId === -1 || activeIframeId === myFrameId);
        if ((remoteOpen || isOpen) && isAllowedFrame) {
          ensureMarkersOnly();
          mountMarkersOnProgressBar();
          syncSlidersUI();
        } else {
          if (markersEl) markersEl.classList.add('vc-hidden');
          if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');
        }
      } else {
        if (markersEl) markersEl.classList.add('vc-hidden');
        if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');
      }
    }, 220);
  }

  function getCleanVideoUrl() {
    const href = IS_TOP_WINDOW ? window.location.href : (document.referrer || window.location.href);
    const v = activeVideo || findLocalVideo();

    // 0. If top window is actively targeting a remote iframe (e.g. embedded YouTube video on Reddit), return its canonical video URL!
    if (IS_TOP_WINDOW && shouldUseRemoteIframe(v) && remoteIframeState?.frameUrl) {
      const fUrl = remoteIframeState.frameUrl;
      const ytEmbed = fUrl.match(/youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{11})/i);
      if (ytEmbed && ytEmbed[1]) {
        return `https://www.youtube.com/watch?v=${ytEmbed[1]}`;
      }
      if (/^https?:\/\//i.test(fUrl) && !/redditmedia\.com/i.test(fUrl)) {
        return fUrl;
      }
    }

    // 1. Check if unclose_shadow.js (MAIN world) resolved a per-video permalink from React Fiber / xgplayer
    if (v?.dataset?.vcPermalink && /^https?:\/\//i.test(v.dataset.vcPermalink)) {
      return v.dataset.vcPermalink;
    }

    // 1.5. On VK / VK Video / YouTube, if the browser address bar already points to a canonical clip/video/watch URL,
    // use it directly BEFORE scanning DOM links (because VK Clips embed a "Полное видео" /video-... link to the 50-minute source video inside the clip caption!)
    try {
      const u = new URL(href);
      const zParam = u.searchParams.get('z');
      if (zParam && /^(video|clip)-?\d+_\d+/i.test(zParam)) {
        const match = zParam.match(/^((?:video|clip)-?\d+_\d+)/i);
        if (match) {
          return `${u.origin}/${match[1]}`;
        }
      }
      if (/(?:^|\.)(?:vk\.com|vk\.ru|vkvideo\.ru)$/i.test(u.hostname)) {
        const pathMatch = u.pathname.match(/^\/((?:video|clip)-?\d+_\d+)/i);
        if (pathMatch && pathMatch[1]) {
          return `${u.origin}/${pathMatch[1]}`;
        }
      }
      if (u.hostname.includes('youtube.com') && u.pathname === '/watch' && u.searchParams.get('v')) {
        return `https://www.youtube.com/watch?v=${u.searchParams.get('v')}`;
      }
      if (u.hostname.includes('youtube.com') && u.pathname.startsWith('/shorts/')) {
        return `${u.origin}${u.pathname}`;
      }
    } catch (_) {}

    // 2. Climb single-visible-video DOM ancestors (including across Shadow DOM boundaries) around active <video> to find post/reel/video permalink on feed sites
    if (v) {
      // On Instagram /reels/audio/... pages, a clicked reel opens inside a dialog/article — extract its canonical /reel/<shortcode>/ link first
      if (/instagram\.com\/reels\/audio\//i.test(href)) {
        const igModal = v.closest?.('[role="dialog"], article, [role="article"]');
        if (igModal) {
          const igLinks = igModal.querySelectorAll('a[href]');
          for (const a of igLinks) {
            const rawHref = a.href || '';
            if (/instagram\.com\/(?:[^/]+\/)?(?:reel|reels|p)\/[A-Za-z0-9_-]{8,15}/i.test(rawHref) && !/\/reels\/audio\//i.test(rawHref)) {
              return rawHref.split('?')[0];
            }
          }
        }
      }
      const isPortraitOrClipContext =
        /\/clips?(?:\/|$)/i.test(href) ||
        (v.videoHeight > 0 && v.videoWidth > 0 && v.videoHeight > v.videoWidth);
      let anc = v.parentElement || (v.getRootNode && v.getRootNode().host) || null;
      for (let d = 0; d < 20 && anc && anc !== document.body; d++) {
        if (anc.tagName === 'SHREDDIT-POST') {
          const postPermalink = anc.getAttribute('permalink') || anc.getAttribute('content-href') || '';
          if (postPermalink) {
            if (/^https?:\/\//i.test(postPermalink)) return postPermalink;
            if (postPermalink.startsWith('/')) return `https://www.reddit.com${postPermalink}`;
          }
        }
        if (countAllNonBlurredVideosIn(anc) > 1) break;
        if (anc.id) {
          const m = anc.id.match(/xgwrapper-\d+-(\d{15,22})/);
          if (m && m[1]) {
            return `https://www.tiktok.com/@_/video/${m[1]}`;
          }
        }
        const links = anc.querySelectorAll ? anc.querySelectorAll('a[href]') : [];
        for (const a of links) {
          const rawHref = a.href || '';
          if (!/^https?:\/\//i.test(rawHref)) continue;
          const isVkLink = /(?:vk\.com|vk\.ru|vkvideo\.ru)\/(?:video|clip)-?\d+_\d+/i.test(rawHref);
          if (isVkLink && isPortraitOrClipContext && /\/video-?\d+_\d+/i.test(rawHref)) {
            // Never pick a horizontal source "/video-..." link ("Полное видео") when viewing a vertical VK Clip!
            continue;
          }
          if (/facebook\.com\/watch\/?\?[^#]*\bv=\d+/i.test(rawHref)) {
            const vm = rawHref.match(/[?&]v=(\d+)/i);
            if (vm && vm[1]) return `https://www.facebook.com/watch/?v=${vm[1]}`;
          }
          if (
            /tiktok\.com\/@[^/]+\/(?:video|photo)\/\d+/i.test(rawHref) ||
            /instagram\.com\/(?:[^/]+\/)?(?:reel|reels|p)\/[A-Za-z0-9_-]+/i.test(rawHref) ||
            /facebook\.com\/(?:reel\/\d+|[^/]+\/videos\/\d+|share\/[rv]\/[^/?#]+)/i.test(rawHref) ||
            /fb\.watch\/[A-Za-z0-9_-]+/i.test(rawHref) ||
            /threads\.(?:net|com)\/(?:@[^/]+\/post|t)\/[A-Za-z0-9_-]+/i.test(rawHref) ||
            /(?:x|twitter)\.com\/[^/]+\/status\/\d+/i.test(rawHref) ||
            isVkLink
          ) {
            return rawHref.split('?')[0];
          }
        }
        const rn = anc.getRootNode ? anc.getRootNode() : null;
        anc = anc.parentElement || (rn && rn.host ? rn.host : null);
      }
    }

    return href;
  }

  function getBaseVideoTitle() {
    const v = activeVideo || findLocalVideo();
    if (v?.dataset?.vcMetaTitle && v.dataset.vcMetaTitle.trim()) {
      return v.dataset.vcMetaTitle.trim();
    }

    // Check if yt-dlp already resolved a clean title/uploader for this URL (crucial for Instagram where document.title is just "Instagram")
    const cleanUrlNow = getCleanVideoUrl();
    const cachedFmtTitle = formatsTitleCache.get(cleanUrlNow);
    if (cachedFmtTitle && !/^(instagram|video)$/i.test(cachedFmtTitle.trim())) {
      return cachedFmtTitle.trim();
    }

    // On Instagram, extract the creator account username from canonical URL or active post/dialog DOM instead of generic "Instagram"
    if (/(^|\.)instagram\.com$/i.test(window.location.hostname)) {
      const igReserved = /^(p|reel|reels|stories|explore|direct|accounts|audio|tv|about|legal|developer)$/i;
      const urlUserMatch = cleanUrlNow.match(/instagram\.com\/([A-Za-z0-9._]{2,35})\/(?:reel|reels|p)\//i);
      if (urlUserMatch && urlUserMatch[1] && !igReserved.test(urlUserMatch[1])) {
        return urlUserMatch[1];
      }
      if (v) {
        const igCard = v.closest?.('[role="dialog"], article, [role="article"]') || v.parentElement?.parentElement?.parentElement;
        if (igCard) {
          const igLinks = igCard.querySelectorAll('a[href^="/"]');
          for (const a of igLinks) {
            const m = (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9._]{2,35})\/?(?:\?.*)?$/);
            if (m && m[1] && !igReserved.test(m[1])) {
              return m[1];
            }
          }
        }
      }
    }

    if (window.location.pathname.startsWith('/shorts/')) {
      const shortsTitle = document.querySelector('ytd-reel-video-renderer[is-active] h2, .ytShortsVideoTitleViewModelShortsVideoTitle');
      if (shortsTitle?.textContent?.trim()) return shortsTitle.textContent.trim();
    }

    // Check inside the single-video feed card for TikTok / Instagram / Threads / X captions
    if (v && /(tiktok\.com|instagram\.com|threads\.net|threads\.com|x\.com|twitter\.com)$/i.test(window.location.hostname)) {
      let anc = v.parentElement;
      for (let d = 0; d < 10 && anc && anc !== document.body; d++) {
        if ((anc.querySelectorAll?.('video')?.length || 0) > 1) break;
        const descEl = anc.querySelector?.('[data-e2e="video-desc"], [data-e2e="browse-video-desc"], [data-testid="tweetText"], [data-e2e="video-author-uniqueid"]');
        if (descEl?.textContent?.trim()) {
          return descEl.textContent.trim().slice(0, 120);
        }
        anc = anc.parentElement;
      }
    }

    // On Pikabu (pikabu.ru), read the title of the specific story card containing the active video
    if (v && /(^|\.)pikabu\.ru$/i.test(window.location.hostname)) {
      const pkbStory = v.closest?.('article.story, .story');
      const pkbTitleEl = pkbStory?.querySelector?.('.story__title-link, .story__title');
      if (pkbTitleEl?.textContent?.trim()) {
        return pkbTitleEl.textContent.trim().slice(0, 140);
      }
    }

    const ytTitle = document.querySelector('h1.ytd-watch-metadata yt-formatted-string, #title h1 yt-formatted-string');
    if (ytTitle?.textContent?.trim()) return ytTitle.textContent.trim();

    const vkTitle = document.querySelector('[data-testid="video_modal_title"], .mv_title, .VideoPageInfoRow__title');
    if (vkTitle?.textContent?.trim()) return vkTitle.textContent.trim();

    // Universal heading check: only use an <h1> if it is visually visible and NOT covered behind a modal/overlay backdrop
    const h1s = document.querySelectorAll('h1');
    for (const h1 of h1s) {
      const h1Txt = h1.textContent?.trim() || '';
      if (h1Txt.length <= 2) continue;
      const r = h1.getBoundingClientRect();
      if (r.width < 20 || r.height < 10 || r.bottom <= 0 || r.top >= window.innerHeight) continue;
      const cx = Math.min(window.innerWidth - 5, Math.max(5, Math.round(r.left + r.width / 2)));
      const cy = Math.min(window.innerHeight - 5, Math.max(5, Math.round(r.top + r.height / 2)));
      const topHit = document.elementFromPoint(cx, cy);
      if (topHit && (h1 === topHit || h1.contains(topHit) || topHit.contains(h1))) {
        return h1Txt;
      }
    }

    // If a video is inside a modal/dialog (like Yandex Rhythms on ya.ru), look for a title or author inside the modal
    if (v) {
      const modalAnc = v.closest?.('[role="dialog"], [aria-modal="true"], [class*="Modal" i], [class*="Popup" i]');
      if (modalAnc) {
        const modalTitleEl = modalAnc.querySelector?.('h2, h3, [class*="title" i], [class*="author" i], a[href]');
        if (modalTitleEl?.textContent?.trim() && modalTitleEl.textContent.trim().length > 2) {
          return modalTitleEl.textContent.trim().slice(0, 100);
        }
      }
    }

    return document.title.replace(/\s*[-|—•·]\s*[^-|—•·]{2,35}$/, '').trim() || document.title.trim() || 'Video';
  }

  function getActiveYouTubeChapterTitle() {
    if (!window.location.hostname.includes('youtube.com')) return '';
    if (mode !== 'fragment') return '';
    const chapters = getYouTubeChapters();
    if (!chapters || chapters.length < 2) return '';

    let matched = null;
    // 1. Check if startTime & endTime match a chapter's boundaries
    for (const c of chapters) {
      if (Math.abs(startTime - c.startTime) <= 2.5 && Math.abs(endTime - c.endTime) <= 2.5) {
        matched = c;
        break;
      }
    }
    // 2. Check if the selected fragment lies entirely inside a single chapter (e.g. user nudged start/end within an episode)
    if (!matched && (endTime - startTime) < videoDuration * 0.9) {
      for (const c of chapters) {
        if (startTime >= c.startTime - 1.5 && endTime <= c.endTime + 1.5) {
          matched = c;
          break;
        }
      }
    }
    if (!matched) return '';
    if (matched.title && matched.title.trim()) {
      return matched.title.trim();
    }
    // Fallback: if player is currently inside this chapter, read the live chapter title on the YouTube player bar
    const curT = getCurrentPlayerTime();
    if (curT >= matched.startTime - 1 && curT <= matched.endTime + 1) {
      const liveTitleEl = document.querySelector('#movie_player .ytp-chapter-title-content, .html5-video-player .ytp-chapter-title-content');
      const liveTxt = (liveTitleEl?.textContent || '').trim();
      if (liveTxt) return liveTxt;
    }
    return '';
  }

  function getVideoTitle() {
    const chapTitle = getActiveYouTubeChapterTitle();
    if (chapTitle) return chapTitle;
    return getBaseVideoTitle();
  }

  function getCurrentPlayerTime() {
    const v = findLocalVideo();
    if (IS_TOP_WINDOW && shouldUseRemoteIframe(v)) {
      return remoteIframeState?.currentTime || 0;
    }
    if (v && Number.isFinite(v.currentTime)) {
      return v.currentTime;
    }
    if (remoteIframeState && Date.now() - remoteIframeState.updatedAt < 3000) {
      return remoteIframeState.currentTime || 0;
    }
    return 0;
  }

  function getActiveNativeVideoHeight() {
    const normalizeDim = (w, h) => {
      const nw = Number(w) || 0;
      const nh = Number(h) || 0;
      if (nw > 0 && nh > 0) return Math.min(nw, nh);
      return nh || nw || 0;
    };
    const v = findLocalVideo();
    if (IS_TOP_WINDOW && shouldUseRemoteIframe(v)) {
      return normalizeDim(remoteIframeState?.videoWidth, remoteIframeState?.videoHeight);
    }
    if (v && (v.videoHeight > 0 || v.videoWidth > 0)) {
      return normalizeDim(v.videoWidth, v.videoHeight);
    }
    return normalizeDim(remoteIframeState?.videoWidth, remoteIframeState?.videoHeight);
  }

  function collectAllKnownStreams() {
    const list = [];
    const rem = pickBestRemoteIframeState();
    if (rem) {
      if (rem.frameUrl && /^https?:\/\//i.test(rem.frameUrl)) {
        list.push({ url: rem.frameUrl, referer: window.location.href });
      }
      if (rem.videoSrc) {
        list.push({ url: rem.videoSrc, referer: rem.frameUrl || window.location.href });
      }
      for (const s of rem.streams || []) {
        list.push({ url: s, referer: rem.frameUrl || window.location.href });
      }
    }

    if (IS_TOP_WINDOW) {
      for (const ifr of queryAllDeep('iframe')) {
        const r = ifr.getBoundingClientRect();
        if (r.width >= 220 && r.height >= 130 && ifr.src && /^https?:\/\//i.test(ifr.src)) {
          list.push({ url: ifr.src, referer: window.location.href });
        }
      }
    }

    const v = activeVideo || findLocalVideo();
    if (v?.dataset?.vcExtraStreams) {
      try {
        const extraArr = JSON.parse(v.dataset.vcExtraStreams);
        if (Array.isArray(extraArr)) {
          for (const u of extraArr) {
            if (u && /^https?:\/\//i.test(u)) {
              list.push({ url: u, referer: window.location.href });
            }
          }
        }
      } catch (_) {}
    }

    const vSrc = getDirectVideoSrc(v);
    if (vSrc) list.push({ url: vSrc, referer: window.location.href });

    if (window.location.hostname.includes('youtube.com')) {
      try {
        const player = document.getElementById('movie_player') || document.getElementById('shorts-player');
        const raw = player?.dataset?.vcYtMeta;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.streamUrls)) {
            for (const item of parsed.streamUrls) {
              if (item?.url && /^https?:\/\//i.test(item.url)) {
                list.push({ url: item.url, referer: window.location.href });
              }
            }
          }
        }
      } catch (_) {}
    }

    for (const s of getPerformanceStreams()) {
      list.push({ url: s, referer: window.location.href });
    }
    return list;
  }

  // Locate the VISIBLE active YouTube progress bar (never a hidden <ytd-shorts> or #inline-preview-player bar!)
  function getActiveYouTubeProgressBar() {
    if (!window.location.hostname.includes('youtube.com')) return null;
    const v = activeVideo || findLocalVideo();
    if (v) {
      const player = v.closest('#movie_player, .html5-video-player');
      if (player) {
        const bar = player.querySelector('.ytp-progress-bar');
        if (bar && bar.getBoundingClientRect().width > 50) return bar;
      }
    }
    const bars = document.querySelectorAll('ytd-watch-flexy #movie_player .ytp-progress-bar, #movie_player .ytp-progress-bar, .html5-video-player .ytp-progress-bar');
    for (const bar of bars) {
      const r = bar.getBoundingClientRect();
      if (r.width > 50 && r.height > 0) return bar;
    }
    return null;
  }

  function getYouTubeChapterContainers(ytBar) {
    const bar = ytBar || getActiveYouTubeProgressBar();
    if (!bar) return [];
    const list = Array.from(bar.querySelectorAll('.ytp-chapter-hover-container'))
      .filter((c) => c.getBoundingClientRect().width > 0);
    if (list.length >= 2) {
      list.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    }
    return list;
  }

  // Extract chapters (episodes) on YouTube from yt-dlp cache, DOM macro-markers, description links, or .ytp-chapter-hover-container segments
  function getYouTubeChapters() {
    if (!window.location.hostname.includes('youtube.com')) return [];
    const pageUrl = getCleanVideoUrl();
    const dur = Math.max(1, videoDuration);

    const ytBar = getActiveYouTubeProgressBar();
    const containers = getYouTubeChapterContainers(ytBar);
    const rects = containers.map((c) => c.getBoundingClientRect());
    const totalContentWidth = rects.reduce((acc, r) => acc + r.width, 0);

    // Precompute visual start ratios (0..1) from the actual chapter containers on the progress bar
    const visualStartRatios = [];
    if (containers.length >= 2 && totalContentWidth > 80) {
      let accumW = 0;
      for (let i = 0; i < rects.length; i++) {
        visualStartRatios.push(i === 0 ? 0 : accumW / totalContentWidth);
        accumW += rects[i].width;
      }
    }

    // Validate that a candidate chapter list matches the currently visible progress bar containers (rejects stale SPA chapters)
    const isChapterListAlignedWithBar = (chaps) => {
      if (!Array.isArray(chaps) || chaps.length < 2) return false;
      if (visualStartRatios.length < 2) return true;
      if (chaps.length !== visualStartRatios.length) return false;
      let totalDiff = 0;
      for (let i = 0; i < chaps.length; i++) {
        const diff = Math.abs((chaps[i].startTime / dur) - visualStartRatios[i]);
        if (diff > 0.08) return false;
        totalDiff += diff;
      }
      return (totalDiff / chaps.length) < 0.04;
    };

    // 1. Exact chapters from yt-dlp (if already fetched)
    const cached = chaptersCache.get(pageUrl);
    if (Array.isArray(cached) && cached.length >= 2 && isChapterListAlignedWithBar(cached)) {
      return cached;
    }

    // Helper: clean a description line into a chapter title after removing the timestamp
    const cleanDescriptionChapterTitle = (rawLine, timeToken) => {
      if (!rawLine) return '';
      let s = rawLine.replace(timeToken, ' ');
      s = s.replace(/\[\s*\]|\(\s*\)/g, ' ');
      // Strip a second end-timestamp if the line had a range like "00:00 - 02:30 Title"
      s = s.replace(/^\s*[-–—~to]+\s*\d{1,2}:\d{2}(?::\d{2})?\b/i, ' ');
      // Strip leading track number like "01." or "1)"
      s = s.replace(/^\s*\d{1,3}\s*[.)]\s*/, '');
      // Strip leading/trailing separators
      s = s.replace(/^[\s\-–—:|•·[\]()]+|[\s\-–—:|•·[\]()]+$/g, '').trim();
      return s;
    };

    // Extract [{ time, title }] from a macro-markers list renderer
    const extractFromMacroList = (listEl) => {
      if (!listEl) return [];
      const items = listEl.querySelectorAll('ytd-macro-markers-list-item-renderer');
      const entries = [];
      for (const item of items) {
        const timeEl = item.querySelector('#time');
        const txt = (timeEl?.textContent || '').trim();
        if (!/^\d{1,2}:\d{2}(?::\d{2})?$/.test(txt)) continue;
        const t = parseTimeInput(txt);
        if (t === null || t < 0 || t >= dur) continue;
        const titleEl = item.querySelector('h4.macro-markers, #details h4, h4, #title');
        const title = (titleEl?.textContent || titleEl?.getAttribute?.('title') || '').trim();
        if (entries.length === 0) {
          if (t <= 15) entries.push({ time: t, title });
        } else if (t > entries[entries.length - 1].time) {
          entries.push({ time: t, title });
        } else if (t === 0 && entries.length >= 2) {
          break;
        }
      }
      return entries;
    };

    // Extract [{ time, title }] from video description text lines / timestamp links
    const extractFromDescription = () => {
      const descEl = document.querySelector('ytd-watch-metadata #description-inline-expander, ytd-watch-metadata #description, #description-inline-expander');
      if (!descEl) return [];
      const lines = (descEl.innerText || descEl.textContent || '').split(/\r?\n/);
      const entries = [];
      for (const line of lines) {
        const m = line.match(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/);
        if (!m) continue;
        const t = parseTimeInput(m[1]);
        if (t === null || t < 0 || t >= dur) continue;
        const title = cleanDescriptionChapterTitle(line, m[1]);
        if (entries.length === 0) {
          if (t <= 15) entries.push({ time: t, title });
        } else if (t > entries[entries.length - 1].time) {
          entries.push({ time: t, title });
        }
      }
      return entries;
    };

    const entriesToChapters = (entries) => entries.map((item, idx) => ({
      startTime: item.time,
      endTime: idx + 1 < entries.length ? entries[idx + 1].time : dur,
      title: item.title || ''
    }));

    // 2. Collect candidate chapter lists (with titles!) from active watch metadata & macro-marker lists
    const candidateEntriesLists = [
      ...Array.from(document.querySelectorAll('ytd-watch-flexy ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-macro-markers-description-chapters"] ytd-macro-markers-list-renderer, ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-macro-markers-description-chapters"] ytd-macro-markers-list-renderer'))
        .map(extractFromMacroList),
      extractFromDescription(),
      ...Array.from(document.querySelectorAll('ytd-macro-markers-list-renderer'))
        .map(extractFromMacroList)
    ];

    let fallbackDomChapters = null;
    for (let entries of candidateEntriesLists) {
      if (!entries || entries.length < 2) continue;
      if (containers.length >= 2 && entries.length > containers.length) {
        entries = entries.slice(0, containers.length);
      }
      if (entries.length >= 2) {
        const chaps = entriesToChapters(entries);
        if (isChapterListAlignedWithBar(chaps)) {
          // Fill in any missing titles from description or cached yt-dlp chapters if available
          const descEntries = candidateEntriesLists[1] || [];
          for (let i = 0; i < chaps.length; i++) {
            if (!chaps[i].title && descEntries[i]?.title) {
              chaps[i].title = descEntries[i].title;
            }
            if (!chaps[i].title && Array.isArray(cached) && cached[i]?.title) {
              chaps[i].title = cached[i].title;
            }
          }
          return chaps;
        }
        if (!fallbackDomChapters) fallbackDomChapters = chaps;
      }
    }

    // 3. Visual chapter segments directly on .ytp-progress-bar (.ytp-chapter-hover-container)
    // Compensate for the 2px gap between containers by summing only actual container widths!
    if (ytBar && containers.length >= 2 && totalContentWidth > 80) {
      const chapters = [];
      let accumWidth = 0;
      for (let i = 0; i < rects.length; i++) {
        const stRatio = i === 0 ? 0 : accumWidth / totalContentWidth;
        accumWidth += rects[i].width;
        const endRatio = i === rects.length - 1 ? 1 : accumWidth / totalContentWidth;
        const st = Math.round(stRatio * dur);
        const et = i === rects.length - 1 ? dur : Math.round(endRatio * dur);
        if (et > st) {
          const domTitle = (fallbackDomChapters && fallbackDomChapters[i]?.title) ||
            (Array.isArray(cached) && cached[i]?.title) || '';
          chapters.push({ startTime: st, endTime: et, title: domTitle });
        }
      }
      if (chapters.length >= 2) return chapters;
    }

    return fallbackDomChapters || [];
  }

  function findChapterAtTime(sec, chaptersList) {
    const chapters = chaptersList || getYouTubeChapters();
    if (!chapters || chapters.length < 2) return null;
    const t = Math.max(0, sec);
    for (let i = 0; i < chapters.length; i++) {
      const c = chapters[i];
      const isLast = i === chapters.length - 1;
      // Use -0.6s tolerance at end of chapter so seeks landing 0.1s..0.5s before next chapter's startTime snap to the next chapter
      if (t >= c.startTime - 0.6 && (t < c.endTime - 0.6 || isLast)) {
        return {
          index: i,
          startTime: Math.max(0, c.startTime),
          endTime: Math.min(videoDuration, c.endTime),
          title: c.title || ''
        };
      }
    }
    return null;
  }

  // Convert video time (seconds) -> visual percentage (0..100%) on the timeline bar
  // On YouTube videos with chapters, each .ytp-chapter-hover-container has a 2px margin gap, so we map chapter times directly to the visual container rects!
  function timeToTimelinePercent(sec, isEnd = false) {
    const dur = Math.max(1, videoDuration);
    if (window.location.hostname.includes('youtube.com')) {
      const ytBar = getActiveYouTubeProgressBar();
      if (ytBar) {
        const barRect = ytBar.getBoundingClientRect();
        const containers = getYouTubeChapterContainers(ytBar);
        if (barRect.width > 80 && containers.length >= 2) {
          const chapters = getYouTubeChapters();
          const t = Math.max(0, Math.min(dur, sec));
          if (containers.length === chapters.length) {
            for (let i = 0; i < chapters.length; i++) {
              const c = chapters[i];
              const isLast = i === chapters.length - 1;
              // For start handle (isEnd=false), if t sits on the boundary between chapter i and i+1, snap to the start of chapter i+1
              if (!isEnd && !isLast && Math.abs(t - c.endTime) < 0.15) {
                continue;
              }
              if (t >= c.startTime - 0.15 && (t <= c.endTime + 0.15 || isLast)) {
                const cRect = containers[i].getBoundingClientRect();
                const span = Math.max(0.01, c.endTime - c.startTime);
                const localFrac = Math.max(0, Math.min(1, (t - c.startTime) / span));
                const visualX = cRect.left + localFrac * cRect.width;
                return Math.min(100, Math.max(0, ((visualX - barRect.left) / barRect.width) * 100));
              }
            }
          }
          // Fallback when containers are present: map time across cumulative container widths so 2px gaps are always included
          const rects = containers.map((c) => c.getBoundingClientRect());
          const totalContentW = rects.reduce((acc, r) => acc + r.width, 0);
          if (totalContentW > 80) {
            const targetContentX = (t / dur) * totalContentW;
            let accumW = 0;
            for (let i = 0; i < rects.length; i++) {
              const r = rects[i];
              const nextAccum = accumW + r.width;
              const isLast = i === rects.length - 1;
              if (!isEnd && !isLast && Math.abs(targetContentX - nextAccum) < 1.2) {
                accumW = nextAccum;
                continue;
              }
              if (targetContentX <= nextAccum + 1.2 || isLast) {
                const localOffset = Math.max(0, Math.min(r.width, targetContentX - accumW));
                const visualX = r.left + localOffset;
                return Math.min(100, Math.max(0, ((visualX - barRect.left) / barRect.width) * 100));
              }
              accumW = nextAccum;
            }
          }
        }
      }
    }
    return Math.min(100, Math.max(0, (sec / dur) * 100));
  }

  // Convert mouse clientX -> video time (seconds), inverse of timeToTimelinePercent
  function clientXToTimelineTime(clientX, barRect) {
    const dur = Math.max(1, videoDuration);
    if (window.location.hostname.includes('youtube.com')) {
      const ytBar = getActiveYouTubeProgressBar();
      if (ytBar) {
        const containers = getYouTubeChapterContainers(ytBar);
        const chapters = getYouTubeChapters();
        if (containers.length >= 2 && containers.length === chapters.length) {
          for (let i = 0; i < containers.length; i++) {
            const cRect = containers[i].getBoundingClientRect();
            const isLast = i === containers.length - 1;
            if ((clientX >= cRect.left - 2 && clientX <= cRect.right + 2) || (isLast && clientX > cRect.right)) {
              const localFrac = Math.max(0, Math.min(1, (clientX - cRect.left) / Math.max(1, cRect.width)));
              const c = chapters[i];
              return c.startTime + localFrac * (c.endTime - c.startTime);
            }
          }
        }
      }
    }
    const ratio = Math.max(0, Math.min(1, (clientX - barRect.left) / Math.max(1, barRect.width)));
    return ratio * dur;
  }

  // Read available YouTube video qualities directly from #movie_player dataset (bridged from MAIN world in unclose_shadow.js)
  function getYouTubePlayerDomQualities() {
    if (IS_TOP_WINDOW && remoteIframeState && Array.isArray(remoteIframeState.ytQualities) && remoteIframeState.ytQualities.length > 0) {
      const v = activeVideo || findLocalVideo();
      if (shouldUseRemoteIframe(v)) {
        return remoteIframeState.ytQualities;
      }
    }
    if (!window.location.hostname.includes('youtube.com') && !window.location.hostname.includes('youtube-nocookie.com')) return null;
    try {
      const u = new URL(window.location.href);
      let expectedVideoId = u.searchParams.get('v') || '';
      if (!expectedVideoId && u.pathname.startsWith('/shorts/')) {
        expectedVideoId = u.pathname.split('/shorts/')[1]?.split('/')[0] || '';
      }
      if (!expectedVideoId && u.pathname.startsWith('/embed/')) {
        expectedVideoId = u.pathname.split('/embed/')[1]?.split('/')[0] || '';
      }
      const player = document.getElementById('movie_player') || document.getElementById('shorts-player') || document.querySelector('.html5-video-player');
      const raw = player?.dataset?.vcYtMeta;
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (expectedVideoId && parsed.videoId && parsed.videoId !== expectedVideoId) {
        return null;
      }
      if (Array.isArray(parsed.qualities) && parsed.qualities.length > 0) {
        return parsed.qualities;
      }
    } catch (_) {}
    return null;
  }

  // Read available TikTok video qualities bridged from MAIN world (unclose_shadow.js) + DOM quality menu
  function getTikTokPlayerDomQualities(videoEl) {
    if (!/tiktok\.com$/i.test(window.location.hostname)) return null;
    const v = videoEl || activeVideo || findLocalVideo();
    if (!v) return null;
    const map = new Map();
    const fallbackSrc = getDirectVideoSrc(v);

    try {
      const raw = v.dataset?.vcTikTokQualities;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const q of parsed) {
            const h = Number(q?.height) || 0;
            if (h >= 240) {
              map.set(h, {
                height: h,
                fps: Number(q.fps) || 30,
                streamUrl: q.streamUrl || fallbackSrc || '',
                hasExactStream: Boolean(q.hasExactStream)
              });
            }
          }
        }
      }
    } catch (_) {}

    // Also check any visible or mounted TikTok quality menu items (540P, 720P, 1080P) inside the active player container
    const pRoot = getPlayerContainer(v) || v.parentElement;
    if (pRoot && pRoot.querySelectorAll) {
      for (const el of pRoot.querySelectorAll('div, span, li, p')) {
        if (el.children.length > 1) continue;
        const txt = (el.textContent || '').trim();
        const m = txt.match(/^(2160|1440|1080|720|540|480|360)\s*p$/i);
        if (m) {
          const h = Number(m[1]);
          if (!map.has(h)) {
            map.set(h, { height: h, fps: 30, streamUrl: fallbackSrc || '', hasExactStream: false });
          }
        }
      }
    }

    const rawNative = getActiveNativeVideoHeight();
    if (rawNative > 0) {
      const TIERS = [360, 480, 540, 720, 1080, 1440, 2160];
      let nativeH = rawNative;
      for (const t of TIERS) {
        if (Math.abs(rawNative - t) / t <= 0.08) {
          nativeH = t;
          break;
        }
      }
      if (nativeH >= 360 && !map.has(nativeH)) {
        map.set(nativeH, { height: nativeH, fps: 30, streamUrl: fallbackSrc || '', hasExactStream: Boolean(fallbackSrc) });
      }
      if (nativeH >= 1080 && map.size <= 1) {
        for (const t of [720, 540]) {
          if (!map.has(t)) map.set(t, { height: t, fps: 30, streamUrl: fallbackSrc || '', hasExactStream: false });
        }
      } else if (nativeH >= 720 && map.size <= 1) {
        if (!map.has(540)) map.set(540, { height: 540, fps: 30, streamUrl: fallbackSrc || '', hasExactStream: false });
      }
    }

    if (map.size === 0) return null;
    return Array.from(map.values()).sort((a, b) => b.height - a.height);
  }

  function getVideoIdentityKey(v, useRemote) {
    const pageUrl = getCleanVideoUrl();
    const directSrc = (!useRemote && v) ? getDirectVideoSrc(v) : (remoteIframeState?.videoSrc || '');
    let elVideoTagId = '';
    if (!useRemote && v) {
      if (!v.dataset.vcElId) {
        v.dataset.vcElId = `v${Math.random().toString(36).slice(2, 8)}`;
      }
      elVideoTagId = `${v.dataset.vcElId}:${v.dataset.vcPermalink || ''}:${v.currentSrc || v.src || ''}`;
    }
    return `${pageUrl}|${directSrc}|${elVideoTagId}`;
  }

  function applyQualityObjectsList(rawQualities, cacheKey) {
    if (!Array.isArray(rawQualities) || rawQualities.length === 0) return;
    const onlyOne = rawQualities.length === 1;
    const maxDetectedFps = rawQualities.reduce((acc, q) => Math.max(acc, Number(q.fps) || 0), 0);
    if (maxDetectedFps >= 20 && maxDetectedFps <= 120) {
      activeVideoFps = Math.round(maxDetectedFps);
    }
    availableQualities = rawQualities.map((q) => ({
      height: q.height,
      fps: Number(q.fps) || 30,
      audioOnly: false,
      container: q.height <= 1080 ? 'mp4' : 'mkv',
      streamUrl: q.streamUrl || '',
      hasExactStream: Boolean(q.hasExactStream),
      label: `${q.height}p${onlyOne ? ' (Original)' : (q.fps > 30 ? ` ${q.fps}fps` : '')}`
    }));
    availableQualities.push({
      height: 0,
      audioOnly: true,
      container: 'mp3',
      streamUrl: rawQualities[0]?.streamUrl || '',
      hasExactStream: true,
      label: '🎵 Audio Only'
    });
    if (cacheKey) {
      formatsCache.set(cacheKey, availableQualities);
    }
    const prevSelected = selectedQuality
      ? availableQualities.find((q) =>
          (selectedQuality.audioOnly && q.audioOnly) ||
          (!selectedQuality.audioOnly && !q.audioOnly && q.height === selectedQuality.height)
        )
      : null;
    selectedQuality = prevSelected || availableQualities.find((q) => !q.audioOnly && q.height === 1080) || availableQualities[0];
    if (selectedQuality?.fps >= 20) {
      activeVideoFps = Math.round(selectedQuality.fps);
    }
    renderQualities();
    syncSlidersUI();
    updateDownloadButtonLabel();
  }

  const liveStatusCache = new Map();

  function hasActiveVideoOnPage() {
    const v = findLocalVideo();
    if (v) return true;
    const rem = pickBestRemoteIframeState();
    if (rem && (rem.videoArea > 0 || rem.duration > 0 || rem.videoSrc || (rem.streams && rem.streams.length > 0))) {
      return true;
    }
    return false;
  }

  function isCurrentVideoLive() {
    const pageUrl = getCleanVideoUrl();
    if (liveStatusCache.get(pageUrl) === true) return true;
    const ytLive = document.querySelector('#movie_player.ytp-live, .html5-video-player.ytp-live, .ytp-live-badge:not([disabled])');
    if (ytLive && ytLive.getBoundingClientRect().width > 0) return true;
    const genericLive = document.querySelector('[data-a-target="player-overlay-live-indicator"], [class*="live-badge" i], [class*="liveIndicator" i]');
    if (genericLive && genericLive.getBoundingClientRect().width > 0) return true;
    const v = activeVideo || findLocalVideo();
    if (v && v.readyState >= 1 && !Number.isFinite(v.duration)) return true;
    return false;
  }

  function setRefreshFormatsBtnState(state, titleText) {
    const btn = byId('vc-fetch-formats-btn');
    if (!btn) return;
    btn.classList.toggle('vc-spinning', state === 'loading');
    btn.classList.toggle('vc-done', state === 'done');
    btn.disabled = (state === 'loading');
    btn.title = titleText || 'Refresh Qualities';
  }

  // Automatically check available qualities on the site (with instant fast-path for direct .mp4/.webm files like on 2ch.su!)
  async function fetchFormatsForCurrentVideo(forceRefresh = false) {
    if (!isContextValid()) return;
    if (!forceRefresh && !hasActiveVideoOnPage()) return;
    const v = findLocalVideo();
    const useRemote = shouldUseRemoteIframe(v);
    const directSrc = (!useRemote && v) ? getDirectVideoSrc(v) : (remoteIframeState?.videoSrc || '');
    const pageUrl = getCleanVideoUrl();
    const cacheKey = getVideoIdentityKey(v, useRemote);

    // Instant 0ms path for Pikabu multi-quality videos (HD / SD / Low)
    const pkbInfo = (!useRemote && v) ? getPikabuVideoInfo(v) : null;
    if (pkbInfo && pkbInfo.qualities.length > 0) {
      availableQualities = pkbInfo.qualities;
      const prevSelected = selectedQuality
        ? availableQualities.find((q) =>
            (selectedQuality.audioOnly && q.audioOnly) ||
            (!selectedQuality.audioOnly && !q.audioOnly && q.height === selectedQuality.height)
          )
        : null;
      selectedQuality = prevSelected || availableQualities[0];
      renderQualities();
      updateDownloadButtonLabel();
      setRefreshFormatsBtnState('done', 'Qualities detected');
      lastAutoFormatsKey = cacheKey;
      return;
    }

    // Instant 0ms path: if playing a direct single-file .mp4 / .webm (e.g. 2ch.su, imageboards, direct video links)
    if (!forceRefresh && directSrc && isDirectSingleFileVideoUrl(directSrc)) {
      const nativeH = getActiveNativeVideoHeight() || 720;
      const container = nativeH <= 1080 ? 'mp4' : 'mkv';
      availableQualities = [
        { height: nativeH, audioOnly: false, container, label: `${nativeH}p (Original)` },
        { height: 0, audioOnly: true, container: 'mp3', label: '🎵 Audio Only' }
      ];
      selectedQuality = availableQualities[0];
      renderQualities();
      updateDownloadButtonLabel();
      setRefreshFormatsBtnState('done', 'Quality detected');
      lastAutoFormatsKey = cacheKey;
      return;
    }

    if (!forceRefresh && formatsCache.has(cacheKey)) {
      const cached = formatsCache.get(cacheKey);
      availableQualities = cached;
      const prevSelected = selectedQuality
        ? availableQualities.find((q) =>
            (selectedQuality.audioOnly && q.audioOnly) ||
            (!selectedQuality.audioOnly && !q.audioOnly && q.height === selectedQuality.height)
          )
        : null;
      selectedQuality = prevSelected || availableQualities.find((q) => !q.audioOnly && q.height === 1080) || availableQualities[0];
      renderQualities();
      updateDownloadButtonLabel();
      lastAutoFormatsKey = cacheKey;
      return;
    }

    if (!forceRefresh && window.location.hostname.includes('youtube.com') && (window.location.pathname === '/' || window.location.pathname === '/results')) {
      return;
    }

    // Instant 0ms YouTube & TikTok player quality extraction (works even under zapret / DPI bypass / TikTok IP blocks)
    const ytDomQuals = getYouTubePlayerDomQualities();
    const ttDomQuals = (!useRemote && v) ? getTikTokPlayerDomQualities(v) : null;
    if (ytDomQuals && ytDomQuals.length > 0) {
      applyQualityObjectsList(ytDomQuals, null);
    } else if (ttDomQuals && ttDomQuals.length > 0) {
      applyQualityObjectsList(ttDomQuals, cacheKey);
      setRefreshFormatsBtnState('done', 'Qualities detected');
      lastAutoFormatsKey = cacheKey;
      if (!forceRefresh) return;
    }

    if (isFetchingFormats && lastAutoFormatsKey === cacheKey && !forceRefresh) return;
    isFetchingFormats = true;
    lastAutoFormatsKey = cacheKey;

    setRefreshFormatsBtnState('loading', 'Detecting qualities...');

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'GET_FORMATS',
        url: pageUrl,
        videoSrc: directSrc,
        nativeVideoHeight: getActiveNativeVideoHeight(),
        extraStreams: collectAllKnownStreams(),
        userAgent: navigator.userAgent
      });
      // Ignore stale response if the user navigated to a different video while yt-dlp was running
      if (getCleanVideoUrl() !== pageUrl) return;
      if (res?.ok && Array.isArray(res.qualities) && res.qualities.length > 0) {
        if (typeof res.isLive === 'boolean') {
          liveStatusCache.set(pageUrl, res.isLive);
        }
        const resolvedName = (/(^|\.)instagram\.com$/i.test(window.location.hostname) && res.uploader)
          ? res.uploader
          : (res.title || res.uploader || '');
        if (resolvedName && !/^(instagram|video)$/i.test(resolvedName.trim())) {
          formatsTitleCache.set(pageUrl, resolvedName.trim().slice(0, 120));
          refreshVideoState();
        }
        if (res.duration && res.duration > 0 && Math.abs(res.duration - videoDuration) > 2) {
          videoDuration = res.duration;
          if (endTime > videoDuration) endTime = videoDuration;
          syncSlidersUI();
          broadcastStateToFrames();
        }
        if (Array.isArray(res.chapters) && res.chapters.length >= 2) {
          chaptersCache.set(pageUrl, res.chapters);
          if (!userManuallyAdjustedSliders) {
            const chap = findChapterAtTime(getCurrentPlayerTime(), res.chapters);
            if (chap && chap.endTime > chap.startTime) {
              startTime = chap.startTime;
              endTime = chap.endTime;
              syncSlidersUI();
              broadcastStateToFrames();
            }
          }
        }
        // Merge yt-dlp qualities with YouTube / TikTok DOM qualities so no tier is ever missing
        const mergedMap = new Map();
        for (const q of res.qualities) {
          if (q.height >= 144) mergedMap.set(q.height, { height: q.height, fps: Number(q.fps) || 30, streamUrl: q.streamUrl || '', hasExactStream: Boolean(q.hasExactStream) });
        }
        const latestDom = getYouTubePlayerDomQualities() || ((!useRemote && v) ? getTikTokPlayerDomQualities(v) : null);
        if (latestDom) {
          for (const q of latestDom) {
            const prev = mergedMap.get(q.height);
            if (!prev || (Number(q.fps) || 30) > prev.fps || (!prev.streamUrl && q.streamUrl)) {
              mergedMap.set(q.height, {
                height: q.height,
                fps: Math.max(prev?.fps || 30, Number(q.fps) || 30),
                streamUrl: q.streamUrl || prev?.streamUrl || '',
                hasExactStream: Boolean(q.hasExactStream || prev?.hasExactStream)
              });
            }
          }
        }
        const mergedList = Array.from(mergedMap.values()).sort((a, b) => b.height - a.height);
        applyQualityObjectsList(mergedList, cacheKey);
        setRefreshFormatsBtnState('done', 'Qualities detected');
      } else {
        const fallbackDom = getYouTubePlayerDomQualities() || ((!useRemote && v) ? getTikTokPlayerDomQualities(v) : null);
        if (fallbackDom && fallbackDom.length > 0) {
          applyQualityObjectsList(fallbackDom, cacheKey);
          setRefreshFormatsBtnState('done', 'Qualities detected');
        } else {
          setRefreshFormatsBtnState('idle', 'Refresh Qualities');
          if (forceRefresh) {
            lastDownloadError = res?.error || 'Could not detect video qualities on this page';
            byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
          }
        }
      }
    } catch (err) {
      setRefreshFormatsBtnState('idle', 'Refresh Qualities');
      if (forceRefresh) {
        lastDownloadError = err?.message || 'Error refreshing qualities';
        byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
      }
    } finally {
      isFetchingFormats = false;
      setTimeout(() => {
        if (!isFetchingFormats) {
          setRefreshFormatsBtnState('idle', 'Refresh Qualities');
        }
      }, 2200);
    }
  }

  function ensureUI() {
    ensureMarkersOnly();
    if (panelEl) {
      ensureMountedInOverlayRoot();
      return;
    }

    const root = getActiveOverlayRoot();
    if (!root) return;

    root.querySelectorAll('#vc-clipper-panel').forEach((el) => el.remove());

    panelEl = document.createElement('div');
    panelEl.id = 'vc-clipper-panel';
    panelEl.className = 'vc-hidden notranslate';
    panelEl.setAttribute('translate', 'no');
    panelEl.innerHTML = `
      <div class="vc-header" id="vc-drag-handle">
        <div class="vc-brand">
          <img class="vc-devil-logo" src="${chrome.runtime.getURL('icons/icon-48.png')}" alt="" aria-hidden="true" />
          <span>HellDownloader</span>
        </div>
        <div class="vc-header-actions">
          <button type="button" class="vc-icon-btn" id="vc-settings-btn" title="Settings">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3"/>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
            </svg>
            <span class="vc-update-dot vc-hidden" id="vc-update-dot"></span>
          </button>
          <button type="button" class="vc-close-btn" id="vc-close-btn" title="Close">
            <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2 2L10 10M10 2L2 10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
          <div class="vc-settings-popover vc-hidden" id="vc-settings-popover">
            <div class="vc-pop-row">
              <span class="vc-pop-label">Hotkey</span>
              <button type="button" class="vc-hotkey-btn" id="vc-hotkey-btn" title="Click to assign a custom shortcut key"></button>
            </div>
            <div class="vc-pop-row">
              <span class="vc-pop-label">Auto-update</span>
              <button type="button" class="vc-autoupdate-btn vc-au-on" id="vc-autoupdate-btn" title="Toggle automatic updates from GitHub">
                <span class="vc-au-box" id="vc-au-box">✓</span>
                <span class="vc-au-label" id="vc-au-label">On</span>
              </button>
            </div>
            <div class="vc-update-banner vc-hidden" id="vc-update-banner">
              <div class="vc-update-title" id="vc-update-title">New version available</div>
              <div class="vc-update-actions">
                <button type="button" class="vc-update-btn-primary" id="vc-manual-update-btn">Update</button>
                <button type="button" class="vc-update-btn-gh" id="vc-open-github-btn">GitHub</button>
              </div>
              <div class="vc-update-msg vc-hidden" id="vc-update-msg"></div>
            </div>
          </div>
        </div>
      </div>
      <div class="vc-body">
        <div class="vc-mode-row">
          <div class="vc-mode-tabs">
            <button type="button" class="vc-mode-tab ${mode === 'full' ? 'vc-active' : ''}" data-mode="full">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <rect x="2" y="4" width="20" height="16" rx="3"/>
                <path d="M10 9l5 3-5 3V9z" fill="currentColor" stroke="none"/>
              </svg>
              <span>Full</span>
            </button>
            <button type="button" class="vc-mode-tab ${mode === 'fragment' ? 'vc-active' : ''}" data-mode="fragment">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="6" cy="6" r="3"/>
                <circle cx="6" cy="18" r="3"/>
                <path d="M20 4L8.12 15.88M14.47 14.48L20 20M8.12 8.12L12 12"/>
              </svg>
              <span>Fragment</span>
            </button>
          </div>
          <button type="button" class="vc-mode-tab vc-shot-btn ${mode === 'screenshot' ? 'vc-active' : ''}" data-mode="screenshot" title="Take a screenshot of current frame">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
              <circle cx="12" cy="13" r="4"/>
            </svg>
            <span>Shot</span>
          </button>
        </div>

        <div class="vc-video-info-top ${isAdvancedView ? '' : 'vc-hidden'}" id="vc-video-info-top">
          <div class="vc-video-title vc-no-video" id="vc-video-title">No video found</div>
          <span class="vc-duration-text ${mode === 'fragment' ? 'vc-hidden' : ''}" id="vc-frag-duration">Duration: 00:30:00</span>
        </div>

        <div class="vc-quality-grid" id="vc-quality-grid"></div>

        <button type="button" class="vc-download-btn" id="vc-download-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3v12m0 0l-5-5m5 5l5-5"/>
            <path d="M4 19h16"/>
          </svg>
          <span id="vc-download-btn-text">Download (1080 MP4)</span>
        </button>

        <div class="vc-progress-box vc-hidden" id="vc-progress-box">
          <div class="vc-progress-bar-bg">
            <div class="vc-progress-bar-fill" id="vc-progress-fill"></div>
          </div>
          <div class="vc-progress-status-row">
            <div class="vc-progress-status" id="vc-progress-status">Preparing...</div>
            <button type="button" class="vc-reveal-inline-btn vc-hidden" id="vc-reveal-btn">📂 Show in Folder</button>
          </div>
          <div class="vc-progress-actions vc-hidden" id="vc-progress-actions">
            <button type="button" class="vc-action-secondary vc-hidden" id="vc-cancel-btn">✖ Cancel</button>
          </div>
        </div>

        <div class="vc-advanced-top ${isAdvancedView && mode === 'fragment' ? '' : 'vc-hidden'}" id="vc-advanced-top">
          <div class="vc-fragment-box ${mode === 'fragment' ? 'vc-expanded' : ''}" id="vc-fragment-box">
            <div class="vc-frag-summary ${mode !== 'fragment' ? 'vc-full-mode' : ''}" id="vc-frag-summary">
              <div class="vc-duration-edit-wrap ${mode !== 'fragment' ? 'vc-hidden' : ''}" id="vc-duration-edit-wrap">
                <span class="vc-duration-label">Duration</span>
                <input type="text" class="vc-time-input vc-duration-input" id="vc-input-duration" value="00:30:00" title="Fragment duration" />
                <button type="button" class="vc-lock-btn ${isDurationLocked ? 'vc-locked' : ''}" id="vc-lock-duration-btn" title="Lock fragment duration (moving one slider moves both)"></button>
              </div>
              <button type="button" class="vc-preview-btn ${mode !== 'fragment' ? 'vc-hidden' : ''}" id="vc-preview-btn">▶ Play</button>
            </div>

            <div class="vc-time-collapse ${mode === 'fragment' ? 'vc-open' : ''}" id="vc-time-collapse">
              <div class="vc-time-rows-wrap" id="vc-time-rows-wrap">
                <div class="vc-time-row">
                  <span class="vc-time-label"><span class="vc-dot-green"></span>Start</span>
                  <div class="vc-time-controls">
                    <button type="button" class="vc-step-btn" data-step="start:-1f" title="Step back 1 frame">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
                    </button>
                    <input type="text" class="vc-time-input" id="vc-input-start" value="00:00:00" />
                    <button type="button" class="vc-step-btn" data-step="start:+1f" title="Step forward 1 frame">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>
                    </button>
                    <button type="button" class="vc-pin-btn" id="vc-set-start-now" title="Set Start to current player frame">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <circle cx="12" cy="12" r="3"/>
                        <path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>
                      </svg>
                    </button>
                  </div>
                </div>

                <div class="vc-time-row">
                  <span class="vc-time-label"><span class="vc-dot-red"></span>End</span>
                  <div class="vc-time-controls">
                    <button type="button" class="vc-step-btn" data-step="end:-1f" title="Step back 1 frame">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
                    </button>
                    <input type="text" class="vc-time-input" id="vc-input-end" value="00:30:00" />
                    <button type="button" class="vc-step-btn" data-step="end:+1f" title="Step forward 1 frame">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>
                    </button>
                    <button type="button" class="vc-pin-btn" id="vc-set-end-now" title="Set End to current player frame">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <circle cx="12" cy="12" r="3"/>
                        <path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="vc-crop-size-row vc-hidden" id="vc-crop-size-row">
            <button type="button" class="vc-crop-toggle-btn" id="vc-crop-toggle-btn" title="Enable interactive area crop frame on video">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6 2v14a2 2 0 0 0 2 2h14"/>
                <path d="M18 22V8a2 2 0 0 0-2-2H2"/>
              </svg>
              <span>Crop</span>
            </button>
            <div class="vc-crop-inputs-wrap vc-hidden" id="vc-crop-inputs-wrap">
              <span class="vc-crop-dim-group">
                <span class="vc-crop-dim-tag">W</span>
                <input type="number" class="vc-crop-input" id="vc-crop-width" min="16" step="2" value="1920" title="Crop width in pixels" />
              </span>
              <span class="vc-crop-x">×</span>
              <span class="vc-crop-dim-group">
                <span class="vc-crop-dim-tag">H</span>
                <input type="number" class="vc-crop-input" id="vc-crop-height" min="16" step="2" value="1080" title="Crop height in pixels" />
              </span>
              <span class="vc-crop-px">px</span>
              <button type="button" class="vc-crop-reset-btn" id="vc-crop-reset" title="Reset crop to full frame">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8"/>
                  <path d="M3 3v5h5"/>
                </svg>
              </button>
            </div>
          </div>
        </div>

        <div class="vc-downloads-section ${isAdvancedView ? '' : 'vc-hidden'}" id="vc-downloads-section">
          <button type="button" class="vc-downloads-toggle-btn" id="vc-downloads-toggle-btn" aria-expanded="false">
            <span class="vc-dl-toggle-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
              </svg>
              <span id="vc-downloads-toggle-label">Downloaded files</span>
            </span>
            <svg class="vc-dl-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
              <path d="M2 3.2L5 6.8L8 3.2H2Z"/>
            </svg>
          </button>

          <div class="vc-downloads-drawer vc-hidden" id="vc-downloads-drawer">
            <div class="vc-downloads-list" id="vc-downloads-list"></div>
            <div class="vc-downloads-footer vc-hidden" id="vc-downloads-footer">
              <div class="vc-downloads-pages" id="vc-downloads-pages"></div>
              <button type="button" class="vc-downloads-clear-btn" id="vc-downloads-clear-btn" title="Clear download history">Clear</button>
            </div>
          </div>
        </div>

        <div class="vc-bottom-bar" id="vc-bottom-bar">
          <button type="button" class="vc-advanced-toggle-btn ${isAdvancedView ? 'vc-open' : ''}" id="vc-advanced-toggle-btn" aria-expanded="${isAdvancedView ? 'true' : 'false'}">
            <svg class="vc-adv-tri" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
              <path d="M2.5 1.5L8 5L2.5 8.5V1.5Z"/>
            </svg>
            <span id="vc-advanced-toggle-label">${isAdvancedView ? 'Hide options' : 'More options'}</span>
          </button>
        </div>

        <div class="vc-post-download-wrap vc-hidden" id="vc-post-download-wrap">
          <div class="vc-post-download-bar">
            <button type="button" class="vc-post-btn vc-report-btn" id="vc-report-bug-btn" title="Report a bug or issue with this video">
              <span class="vc-post-emoji" aria-hidden="true">😡</span>
              <span>Report Bug</span>
            </button>
            <button type="button" class="vc-post-btn vc-donate-btn" id="vc-donate-btn" title="Support the developer">
              <span class="vc-post-emoji" aria-hidden="true">🔥</span>
              <span>Donate</span>
            </button>
          </div>
          <div class="vc-bug-drawer vc-hidden" id="vc-bug-drawer">
            <textarea class="vc-bug-input" id="vc-bug-input" rows="2" placeholder="Describe the issue (logs & URL will be attached)..."></textarea>
            <div class="vc-bug-actions">
              <button type="button" class="vc-bug-send-btn" id="vc-bug-send-btn">📨 Send Report</button>
              <button type="button" class="vc-bug-cancel-btn" id="vc-bug-close-btn">Cancel</button>
            </div>
            <div class="vc-bug-status vc-hidden" id="vc-bug-status"></div>
          </div>
        </div>
      </div>
    `;
    root.appendChild(panelEl);
    shieldElementEventsFromPage(panelEl);

    bindPanelEvents();
    updateHotkeyButtonText();
    updateAutoUpdateUI();
    renderQualities();
    updateDownloadButtonLabel();
  }

  function updateAutoUpdateUI() {
    const btn = byId('vc-autoupdate-btn');
    const box = byId('vc-au-box');
    const lbl = byId('vc-au-label');
    if (btn && box) {
      btn.classList.toggle('vc-au-on', autoUpdateEnabled);
      btn.classList.toggle('vc-au-off', !autoUpdateEnabled);
      box.textContent = autoUpdateEnabled ? '✓' : '';
      if (lbl) lbl.textContent = autoUpdateEnabled ? 'On' : 'Off';
    }
    const showUpdateAlert = !autoUpdateEnabled && Boolean(availableUpdateVersion);
    byId('vc-update-dot')?.classList.toggle('vc-hidden', !showUpdateAlert);
    const banner = byId('vc-update-banner');
    const titleEl = byId('vc-update-title');
    if (banner) {
      banner.classList.toggle('vc-hidden', !showUpdateAlert);
    }
    if (titleEl && availableUpdateVersion) {
      titleEl.textContent = `New version v${availableUpdateVersion.replace(/^v/i, '')} available`;
    }
  }

  async function refreshUpdateStatus() {
    if (!isContextValid()) return;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_UPDATE_STATUS' });
      if (res && res.ok) {
        if (typeof res.autoUpdate === 'boolean') autoUpdateEnabled = res.autoUpdate;
        availableUpdateVersion = res.updateAvailableVersion || '';
        updateAutoUpdateUI();
      }
    } catch (_) {}
  }

  function renderDownloadHistoryUI() {
    const listEl = byId('vc-downloads-list');
    const footerEl = byId('vc-downloads-footer');
    const pagesEl = byId('vc-downloads-pages');
    if (!listEl) return;

    if (!Array.isArray(historyItems) || historyItems.length === 0) {
      listEl.innerHTML = '<div class="vc-dl-empty">No downloads yet</div>';
      footerEl?.classList.add('vc-hidden');
      return;
    }

    const totalPages = Math.min(3, Math.max(1, Math.ceil(historyItems.length / HISTORY_PAGE_SIZE)));
    if (historyPage >= totalPages) historyPage = totalPages - 1;
    if (historyPage < 0) historyPage = 0;

    const startIdx = historyPage * HISTORY_PAGE_SIZE;
    const pageSlice = historyItems.slice(startIdx, startIdx + HISTORY_PAGE_SIZE);

    listEl.innerHTML = '';
    for (const item of pageSlice) {
      const row = document.createElement('div');
      row.className = `vc-dl-item${item.exists === false ? ' vc-dl-missing' : ''}`;

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'vc-dl-open-btn';
      openBtn.title = item.exists === false
        ? `${item.fileName || item.title} (File moved or deleted)`
        : `Open ${item.fileName || item.title}`;

      const badge = document.createElement('span');
      const modeTag = item.mode === 'screenshot'
        ? 'PNG'
        : (item.mode === 'audio' || item.ext === 'mp3' ? 'MP3' : (item.mode === 'fragment' ? 'CUT' : (item.ext || 'MP4').toUpperCase()));
      badge.className = `vc-dl-badge vc-dl-badge-${item.mode === 'screenshot' ? 'shot' : (modeTag === 'MP3' ? 'mp3' : (item.mode === 'fragment' ? 'cut' : 'vid'))}`;
      badge.textContent = modeTag;

      const textWrap = document.createElement('span');
      textWrap.className = 'vc-dl-text';
      textWrap.textContent = item.title || item.fileName || 'File';

      const meta = document.createElement('span');
      meta.className = 'vc-dl-meta';
      meta.textContent = item.quality || '';

      openBtn.appendChild(badge);
      openBtn.appendChild(textWrap);
      if (item.quality) openBtn.appendChild(meta);

      openBtn.addEventListener('click', async () => {
        if (!item.filePath) return;
        const r = await chrome.runtime.sendMessage({ type: 'OPEN_FILE', filePath: item.filePath }).catch(() => null);
        if (r && !r.ok) {
          item.exists = false;
          renderDownloadHistoryUI();
        }
      });

      const folderBtn = document.createElement('button');
      folderBtn.type = 'button';
      folderBtn.className = 'vc-dl-folder-btn';
      folderBtn.title = 'Show in Folder';
      folderBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
      folderBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!item.filePath) return;
        chrome.runtime.sendMessage({ type: 'REVEAL_FILE', filePath: item.filePath }).catch(() => {});
      });

      row.appendChild(openBtn);
      row.appendChild(folderBtn);
      listEl.appendChild(row);
    }

    if (footerEl && pagesEl) {
      footerEl.classList.remove('vc-hidden');
      pagesEl.innerHTML = '';
      if (totalPages > 1) {
        for (let p = 0; p < totalPages; p++) {
          const pb = document.createElement('button');
          pb.type = 'button';
          pb.className = `vc-dl-page-btn${p === historyPage ? ' vc-active' : ''}`;
          pb.textContent = String(p + 1);
          pb.addEventListener('click', () => {
            historyPage = p;
            renderDownloadHistoryUI();
          });
          pagesEl.appendChild(pb);
        }
      }
    }
  }

  async function refreshDownloadHistory() {
    if (!isContextValid()) return;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_HISTORY' });
      if (res && res.ok && Array.isArray(res.items)) {
        historyItems = res.items;
        renderDownloadHistoryUI();
      }
    } catch (_) {}
  }

  function getHotkeyLabel(hk) {
    if (!hk) return 'Shift+F8';
    if (hk.label && typeof hk.label === 'string' && hk.label !== 'undefined') return hk.label;
    const parts = [];
    if (hk.ctrlKey || hk.ctrl) parts.push('Ctrl');
    if (hk.altKey || hk.alt) parts.push('Alt');
    if (hk.shiftKey || hk.shift) parts.push('Shift');
    const rawKey = hk.code && hk.code.startsWith('Key') ? hk.code.slice(3) : (hk.key || hk.code || 'F8');
    parts.push(String(rawKey).toUpperCase());
    return parts.join('+');
  }

  function updateHotkeyButtonText() {
    const btn = byId('vc-hotkey-btn');
    if (!btn) return;
    btn.textContent = isRecordingHotkey ? 'Press a key...' : getHotkeyLabel(currentHotkey);
    btn.classList.toggle('vc-recording', isRecordingHotkey);
  }

  let lastRenderedQualitiesSig = '';
  let refreshFormatsBtnEl = null;

  function ensureRefreshFormatsButton() {
    if (!refreshFormatsBtnEl) {
      refreshFormatsBtnEl = document.createElement('button');
      refreshFormatsBtnEl.type = 'button';
      refreshFormatsBtnEl.className = 'vc-refresh-formats-btn';
      refreshFormatsBtnEl.id = 'vc-fetch-formats-btn';
      refreshFormatsBtnEl.title = 'Refresh Qualities';
      refreshFormatsBtnEl.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
          <path d="M21 3v6h-6"/>
        </svg>
      `;
      refreshFormatsBtnEl.addEventListener('click', () => {
        fetchFormatsForCurrentVideo(true);
      });
    }
    return refreshFormatsBtnEl;
  }

  function renderQualities(forceRender = false) {
    const grid = byId('vc-quality-grid');
    if (!grid) return;

    const isShotMode = mode === 'screenshot';
    if (isShotMode && selectedQuality?.audioOnly) {
      const firstVid = availableQualities.find((q) => !q.audioOnly);
      if (firstVid) selectedQuality = firstVid;
    }

    const visibleQualities = isShotMode
      ? availableQualities.filter((q) => !q.audioOnly)
      : availableQualities;

    const sig = JSON.stringify({
      adv: isAdvancedView,
      shot: isShotMode,
      selH: selectedQuality?.height || 0,
      selAud: Boolean(selectedQuality?.audioOnly),
      list: visibleQualities.map((q) => ({
        h: q.height,
        aud: Boolean(q.audioOnly),
        c: q.container || '',
        lbl: q.label || ''
      }))
    });
    if (!forceRender && sig === lastRenderedQualitiesSig && grid.children.length > 0) {
      return;
    }
    lastRenderedQualitiesSig = sig;
    grid.innerHTML = '';

    for (const q of visibleQualities) {
      const item = document.createElement('button');
      item.type = 'button';
      const isSelected = (q.audioOnly && selectedQuality.audioOnly) ||
        (!q.audioOnly && !selectedQuality.audioOnly && q.height === selectedQuality.height);
      const isAudio = Boolean(q.audioOnly);
      item.className = `vc-quality-item${isSelected ? ' vc-selected' : ''}`;

      const numLabel = isAudio
        ? 'MP3'
        : `${q.height}p`;
      item.title = q.label || numLabel;
      item.innerHTML = `<span class="vc-q-name">${numLabel}</span>`;

      item.addEventListener('click', () => {
        selectedQuality = q;
        if (q.fps >= 20) {
          activeVideoFps = Math.round(q.fps);
        }
        renderQualities(true);
        syncSlidersUI();
        syncCropInputsUI();
        updateDownloadButtonLabel();
        mountMarkersOnProgressBar();
        broadcastStateToFrames();
      });

      grid.appendChild(item);
    }

    // Place Refresh Qualities button immediately after the qualities with identical cell size
    grid.appendChild(ensureRefreshFormatsButton());
  }

  function updateDownloadButtonLabel() {
    const lbl = byId('vc-download-btn-text') || byId('vc-download-btn');
    if (!lbl) return;
    if (mode === 'screenshot') {
      const h = (!selectedQuality?.audioOnly && selectedQuality?.height)
        ? selectedQuality.height
        : (availableQualities.find((q) => !q.audioOnly)?.height || 1080);
      lbl.textContent = `Download (${h} PNG)`;
    } else if (selectedQuality?.audioOnly) {
      lbl.textContent = 'Download (MP3)';
    } else {
      const h = selectedQuality?.height || 1080;
      const ext = (selectedQuality?.container || (h <= 1080 ? 'mp4' : 'mkv')).toUpperCase();
      lbl.textContent = `Download (${h} ${ext})`;
    }
  }

  function syncSlidersUI() {
    const startPct = timeToTimelinePercent(startTime, false);
    const endPct = timeToTimelinePercent(endTime, true);

    const handleStart = byId('vc-handle-start');
    const handleEnd = byId('vc-handle-end');
    const selection = byId('vc-track-selection');
    const tipStart = byId('vc-tooltip-start');
    const tipEnd = byId('vc-tooltip-end');
    const inputStart = byId('vc-input-start');
    const inputEnd = byId('vc-input-end');
    const inputDur = byId('vc-input-duration');
    const lockBtn = byId('vc-lock-duration-btn');
    const fragDur = byId('vc-frag-duration');
    const durEditWrap = byId('vc-duration-edit-wrap');

    if (handleStart) handleStart.style.left = `${startPct}%`;
    if (handleEnd) handleEnd.style.left = `${endPct}%`;
    if (selection) {
      selection.style.left = `${startPct}%`;
      selection.style.width = `${Math.max(0, endPct - startPct)}%`;
    }
    if (tipStart) tipStart.textContent = formatTime(startTime);
    if (tipEnd) tipEnd.textContent = formatTime(endTime);
    if (inputStart && document.activeElement !== inputStart) {
      inputStart.value = formatTime(startTime);
    }
    if (inputEnd && document.activeElement !== inputEnd) {
      inputEnd.value = formatTime(endTime);
    }
    const fragLen = Math.max(0, endTime - startTime);
    if (inputDur && document.activeElement !== inputDur) {
      inputDur.value = formatTime(fragLen);
    }
    if (lockBtn) {
      lockBtn.innerHTML = isDurationLocked
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
      lockBtn.classList.toggle('vc-locked', isDurationLocked);
    }
    if (fragDur) {
      const displayDur = mode === 'fragment' ? fragLen : videoDuration;
      fragDur.textContent = mode === 'screenshot'
        ? `Frame: ${formatTime(getCurrentPlayerTime())}`
        : `Duration: ${formatTime(displayDur)}`;
      fragDur.classList.toggle('vc-hidden', mode === 'fragment');
    }
    if (durEditWrap) {
      durEditWrap.classList.toggle('vc-hidden', mode !== 'fragment');
    }
    syncCropInputsUI();
    const titleEl = byId('vc-video-title');
    if (titleEl) {
      if (hasActiveVideoOnPage()) {
        const t = getVideoTitle();
        titleEl.textContent = t;
        titleEl.title = t;
        titleEl.classList.remove('vc-no-video');
      } else {
        titleEl.textContent = 'No video found';
        titleEl.title = 'No video found';
        titleEl.classList.add('vc-no-video');
      }
    }
  }

  let lastExactBarRatio = null;
  let lastExactVideoSize = '';

  function mountMarkersOnProgressBar(fastScroll = false) {
    if (!isOpen && !remoteOpen) {
      if (markersEl) markersEl.classList.add('vc-hidden');
      if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');
      if (cropOverlayEl) cropOverlayEl.classList.add('vc-hidden');
      return;
    }

    if (!fastScroll) {
      ensureMountedInOverlayRoot();
    }

    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    const v = (fastScroll && activeVideo && activeVideo.isConnected) ? activeVideo : findLocalVideo();
    if (IS_TOP_WINDOW && shouldUseRemoteIframe(v)) {
      activeVideo = null;
      if (markersEl) markersEl.classList.add('vc-hidden');
      if (cropOverlayEl) cropOverlayEl.classList.add('vc-hidden');
      if ((mode === 'full' || mode === 'screenshot') && videoHighlightEl && !fsEl && remoteIframeState?.topRect) {
        const tr = findMatchingTopIframeRect(remoteIframeState.frameUrl) || remoteIframeState.topRect;
        if (tr && tr.width >= 130 && tr.height >= 100 && tr.bottom >= 40 && tr.top <= window.innerHeight - 40) {
          videoHighlightEl.classList.remove('vc-hidden');
          stripPopoverIfPresent(videoHighlightEl);
          setBoxBoundsImportant(videoHighlightEl, tr.left, tr.top, tr.width, tr.height);
          return;
        }
      }
      if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');
      return;
    }

    activeVideo = v;

    if (mode === 'full' || mode === 'screenshot') {
      if (markersEl) markersEl.classList.add('vc-hidden');
      if (cropOverlayEl) cropOverlayEl.classList.add('vc-hidden');
      if (v && videoHighlightEl && !fsEl) {
        const pRoot = getPlayerContainer(v);
        const vRect = getVisibleVideoRect(v, pRoot, fastScroll);
        if (vRect.width >= 130 && vRect.height >= 70 && vRect.bottom >= 40 && vRect.top <= window.innerHeight - 40) {
          videoHighlightEl.classList.remove('vc-hidden');
          stripPopoverIfPresent(videoHighlightEl);
          setBoxBoundsImportant(videoHighlightEl, vRect.left, vRect.top, vRect.width, vRect.height);

          const actualHRect = videoHighlightEl.getBoundingClientRect();
          if (actualHRect.width > 0 && Math.abs(actualHRect.width - vRect.width) > 2) {
            const zoomScale = actualHRect.width / vRect.width;
            if (zoomScale > 0.25 && zoomScale < 4 && Math.abs(zoomScale - 1) > 0.01) {
              setBoxBoundsImportant(
                videoHighlightEl,
                vRect.left / zoomScale,
                vRect.top / zoomScale,
                vRect.width / zoomScale,
                vRect.height / zoomScale
              );
            }
          }
        } else {
          videoHighlightEl.classList.add('vc-hidden');
        }
      } else if (videoHighlightEl) {
        videoHighlightEl.classList.add('vc-hidden');
      }
      return;
    }

    if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');

    // Position the interactive red crop frame over the active video image in Cut Fragment mode (only when Crop Area button is enabled)
    const isAudioForCrop = IS_TOP_WINDOW ? Boolean(selectedQuality?.audioOnly) : Boolean(remoteAudioOnly);
    if (cropOverlayEl) {
      if (v && isCropEnabled && !isAudioForCrop) {
        const imgRect = getVideoImageRect(v, fastScroll);
        if (imgRect && imgRect.width >= 80 && imgRect.height >= 50 && imgRect.bottom >= 40 && imgRect.top <= window.innerHeight - 40) {
          cropOverlayEl.classList.remove('vc-hidden');
          stripPopoverIfPresent(cropOverlayEl);
          setBoxBoundsImportant(cropOverlayEl, imgRect.left, imgRect.top, imgRect.width, imgRect.height);

          const actualCRect = cropOverlayEl.getBoundingClientRect();
          if (actualCRect.width > 0 && Math.abs(actualCRect.width - imgRect.width) > 2) {
            const zoomScale = actualCRect.width / imgRect.width;
            if (zoomScale > 0.25 && zoomScale < 4 && Math.abs(zoomScale - 1) > 0.01) {
              setBoxBoundsImportant(
                cropOverlayEl,
                imgRect.left / zoomScale,
                imgRect.top / zoomScale,
                imgRect.width / zoomScale,
                imgRect.height / zoomScale
              );
            }
          }
          updateCropBoxDOM();
        } else {
          cropOverlayEl.classList.add('vc-hidden');
        }
      } else {
        cropOverlayEl.classList.add('vc-hidden');
      }
    }

    if (!markersEl) return;

    markersEl.classList.add('vc-fallback-fixed');

    const ytSettingsPopup = document.querySelector('.ytp-settings-menu');
    if (ytSettingsPopup && window.getComputedStyle(ytSettingsPopup).display !== 'none') {
      markersEl.classList.add('vc-hidden');
      return;
    }

    if (v) {
      const found = findLocalTimelineRect(v);
      if (!found || found.vRect.bottom < 45 || found.vRect.top > window.innerHeight - 45 || found.vRect.width < 130) {
        markersEl.classList.add('vc-hidden');
        return;
      }

      const { rect: r, vRect, pRect: rawPRect, isExact } = found;
      const pRect = rawPRect || vRect;
      const sizeKey = `${Math.round(pRect.width)}x${Math.round(pRect.height)}`;

      let barMetrics;
      if (isExact && r && r.width > 60) {
        barMetrics = {
          leftOffset: r.left - pRect.left,
          width: r.width,
          bottomOffset: pRect.bottom - (r.top + r.height / 2),
          height: Math.max(6, Math.min(12, r.height || 8))
        };
        // Remember exact timeline position so if player controls auto-hide on mouse idle, sliders stay at the exact same spot!
        if (!lastExactBarRatio || lastExactVideoSize !== sizeKey || found.isExplicit || barMetrics.width >= lastExactBarRatio.width - 4) {
          lastExactBarRatio = barMetrics;
          lastExactVideoSize = sizeKey;
        } else {
          barMetrics = lastExactBarRatio;
        }
      } else if (lastExactBarRatio && lastExactVideoSize === sizeKey) {
        barMetrics = lastExactBarRatio;
      } else {
        barMetrics = {
          leftOffset: 14,
          width: Math.max(80, pRect.width - 28),
          bottomOffset: 18,
          height: 8
        };
      }

      const centerY = Math.min(window.innerHeight - 8, Math.max(8, pRect.bottom - barMetrics.bottomOffset));
      const targetLeft = Math.max(4, pRect.left + barMetrics.leftOffset);
      const targetWidth = Math.min(window.innerWidth - targetLeft - 4, Math.max(80, barMetrics.width));
      const targetTop = centerY - barMetrics.height / 2;
      const targetHeight = barMetrics.height;

      markersEl.classList.remove('vc-hidden');
      stripPopoverIfPresent(markersEl);
      setBoxBoundsImportant(markersEl, targetLeft, targetTop, targetWidth, targetHeight);

      // Universal compensation for pages that apply CSS zoom on <html> or <body> (e.g. ivi.tv sets html { zoom: 1.25 } on 2K/4K screens)
      const actualRect = markersEl.getBoundingClientRect();
      if (actualRect.width > 0 && Math.abs(actualRect.width - targetWidth) > 1.5) {
        const zoomScale = actualRect.width / targetWidth;
        if (zoomScale > 0.25 && zoomScale < 4 && Math.abs(zoomScale - 1) > 0.01) {
          setBoxBoundsImportant(
            markersEl,
            targetLeft / zoomScale,
            targetTop / zoomScale,
            targetWidth / zoomScale,
            targetHeight / zoomScale
          );
        }
      }

      if (isPreviewingLoop && v.currentTime >= endTime) {
        v.pause();
        isPreviewingLoop = false;
        const prevBtn = byId('vc-preview-btn');
        if (prevBtn) prevBtn.textContent = '▶ Play';
      }
      return;
    }

    markersEl.classList.add('vc-hidden');
  }

  function broadcastStateToFrames() {
    if (!IS_TOP_WINDOW) return;
    const v = findLocalVideo();
    const usingRemote = shouldUseRemoteIframe(v);
    activeIframeId = usingRemote && remoteIframeState ? remoteIframeState.senderFrameId : 0;

    relayToTab({
      type: 'VC_SYNC_STATE',
      remoteOpen: isOpen,
      activeIframeId,
      mode,
      startTime,
      endTime,
      videoDuration,
      isDurationLocked,
      lockedDuration,
      cropRect: { ...cropRect },
      isCropEnabled: Boolean(isCropEnabled),
      audioOnly: Boolean(selectedQuality?.audioOnly)
    });
  }

  function refreshVideoState() {
    const v = findLocalVideo();
    const useRemote = shouldUseRemoteIframe(v);
    activeVideo = useRemote ? null : v;
    const nextActiveIframeId = (useRemote && remoteIframeState) ? remoteIframeState.senderFrameId : 0;
    if (IS_TOP_WINDOW && nextActiveIframeId !== activeIframeId) {
      broadcastStateToFrames();
    }

    const titleEl = byId('vc-video-title');
    if (titleEl) {
      if (hasActiveVideoOnPage()) {
        const t = getVideoTitle();
        titleEl.textContent = t;
        titleEl.title = t;
        titleEl.classList.remove('vc-no-video');
      } else {
        titleEl.textContent = 'No video found';
        titleEl.title = 'No video found';
        titleEl.classList.add('vc-no-video');
      }
    }

    let detectedDur = 0;
    let isAdNow = false;

    if (useRemote && remoteIframeState && remoteIframeState.duration > 0) {
      isAdNow = Boolean(remoteIframeState.isAd);
      detectedDur = remoteIframeState.duration;
    } else if (v) {
      isAdNow = isLikelyAdOrPreviewVideo(v);
      detectedDur = detectFallbackDurationFromDOM(v);
    } else if (remoteIframeState && remoteIframeState.duration > 0) {
      isAdNow = Boolean(remoteIframeState.isAd);
      detectedDur = remoteIframeState.duration;
    } else {
      detectedDur = detectFallbackDurationFromDOM(null);
    }

    const currentVideoIdentity = getVideoIdentityKey(v, useRemote);
    const isNewVideo = (currentVideoIdentity !== lastVideoKey);

    if (isNewVideo) {
      cropRect = { x: 0, y: 0, w: 1, h: 1 };
      isCropEnabled = false;
      lastScreenshot = null;
    }

    if (detectedDur > 0 && !isAdNow) {
      if (isNewVideo || videoDuration === 100) {
        lastVideoKey = currentVideoIdentity;
        userManuallyAdjustedSliders = false;
        videoDuration = detectedDur;
        const curTime = getCurrentPlayerTime();
        const activeChap = findChapterAtTime(curTime);
        if (activeChap && activeChap.endTime > activeChap.startTime) {
          startTime = activeChap.startTime;
          endTime = activeChap.endTime;
        } else {
          startTime = (curTime > 0 && curTime < videoDuration - 1) ? curTime : 0;
          endTime = videoDuration;
        }
        broadcastStateToFrames();
      } else if (Math.abs(detectedDur - videoDuration) > 1) {
        // Always keep videoDuration accurately synced to the real <video>.duration (fixes YouTube slider offset!)
        videoDuration = detectedDur;
        if (endTime > videoDuration) endTime = videoDuration;
        if (startTime >= endTime) startTime = Math.max(0, endTime - 5);
        broadcastStateToFrames();
      }
    }

    // Automatically check available qualities whenever a new video is opened while the panel is visible
    if (isOpen && currentVideoIdentity !== lastAutoFormatsKey) {
      fetchFormatsForCurrentVideo(false);
    } else if (isOpen && /tiktok\.com$/i.test(window.location.hostname) && !useRemote && v) {
      const ttQuals = getTikTokPlayerDomQualities(v);
      const currentVidQuals = availableQualities.filter((q) => !q.audioOnly);
      const currentExactCount = currentVidQuals.filter((q) => q.hasExactStream && q.streamUrl).length;
      const newExactCount = ttQuals ? ttQuals.filter((q) => q.hasExactStream && q.streamUrl).length : 0;
      if (ttQuals && (ttQuals.length > currentVidQuals.length || newExactCount > currentExactCount)) {
        applyQualityObjectsList(ttQuals, currentVideoIdentity);
      }
    }

    ensureMountedInOverlayRoot();
    mountMarkersOnProgressBar();
    syncSlidersUI();
  }

  function bindPanelEvents() {
    byId('vc-close-btn')?.addEventListener('click', () => {
      toggleUI(false);
    });

    const settingsBtn = byId('vc-settings-btn');
    const settingsPop = byId('vc-settings-popover');
    settingsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!settingsPop) return;
      const willOpen = settingsPop.classList.contains('vc-hidden');
      settingsPop.classList.toggle('vc-hidden', !willOpen);
      settingsBtn.classList.toggle('vc-active', willOpen);
    });
    panelEl?.addEventListener('pointerdown', (e) => {
      if (!settingsPop || settingsPop.classList.contains('vc-hidden')) return;
      if (!e.target.closest('#vc-settings-popover, #vc-settings-btn')) {
        settingsPop.classList.add('vc-hidden');
        settingsBtn?.classList.remove('vc-active');
      }
    });

    byId('vc-hotkey-btn')?.addEventListener('click', () => {
      isRecordingHotkey = !isRecordingHotkey;
      updateHotkeyButtonText();
    });

    byId('vc-autoupdate-btn')?.addEventListener('click', async () => {
      autoUpdateEnabled = !autoUpdateEnabled;
      updateAutoUpdateUI();
      try {
        await chrome.storage.local.set({ vcAutoUpdateV1: autoUpdateEnabled });
      } catch (_) {}
      await chrome.runtime.sendMessage({ type: 'SET_AUTOUPDATE', enabled: autoUpdateEnabled }).catch(() => {});
      if (!autoUpdateEnabled) {
        refreshUpdateStatus();
      }
    });

    byId('vc-manual-update-btn')?.addEventListener('click', async () => {
      const btn = byId('vc-manual-update-btn');
      const msgEl = byId('vc-update-msg');
      if (!btn) return;
      btn.disabled = true;
      btn.textContent = 'Updating...';
      if (msgEl) {
        msgEl.classList.add('vc-hidden');
        msgEl.textContent = '';
      }
      try {
        const res = await chrome.runtime.sendMessage({ type: 'MANUAL_UPDATE' });
        if (res && res.ok && res.updated) {
          availableUpdateVersion = '';
          if (msgEl) {
            msgEl.textContent = `Updated to v${res.version}! Reloading...`;
            msgEl.classList.remove('vc-hidden');
          }
          chrome.runtime.sendMessage({ type: 'RELOAD_EXTENSION' }).catch(() => {});
        } else {
          btn.disabled = false;
          btn.textContent = 'Update';
          if (msgEl) {
            msgEl.textContent = res?.error || 'Already up to date';
            msgEl.classList.remove('vc-hidden');
          }
        }
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Update';
        if (msgEl) {
          msgEl.textContent = err?.message || 'Update failed';
          msgEl.classList.remove('vc-hidden');
        }
      }
    });

    byId('vc-open-github-btn')?.addEventListener('click', () => {
      chrome.runtime.sendMessage({
        type: 'OPEN_EXTERNAL_URL',
        url: 'https://github.com/ArkadyYum/HellDownloader/releases/latest'
      }).catch(() => {});
    });

    byId('vc-downloads-toggle-btn')?.addEventListener('click', () => {
      isHistoryOpen = !isHistoryOpen;
      const drawer = byId('vc-downloads-drawer');
      const toggleBtn = byId('vc-downloads-toggle-btn');
      drawer?.classList.toggle('vc-hidden', !isHistoryOpen);
      toggleBtn?.classList.toggle('vc-open', isHistoryOpen);
      toggleBtn?.setAttribute('aria-expanded', isHistoryOpen ? 'true' : 'false');
      if (isHistoryOpen) {
        historyPage = 0;
        refreshDownloadHistory();
      }
    });

    byId('vc-downloads-clear-btn')?.addEventListener('click', async () => {
      const res = await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' }).catch(() => null);
      if (res && res.ok) {
        historyItems = [];
        historyPage = 0;
        renderDownloadHistoryUI();
      }
    });

    const header = byId('vc-drag-handle');
    let isDraggingPanel = false;
    let panelPointerId = null;
    let dragOffsetX = 0;
    let dragOffsetY = 0;

    const stopPanelDrag = () => {
      if (!isDraggingPanel) return;
      isDraggingPanel = false;
      if (panelPointerId !== null && header) {
        try { header.releasePointerCapture(panelPointerId); } catch (_) {}
        panelPointerId = null;
      }
      if (dragShieldEl) dragShieldEl.classList.add('vc-hidden');
    };

    header?.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target.closest('button, #vc-settings-popover')) return;
      e.preventDefault();
      isDraggingPanel = true;
      const rect = panelEl.getBoundingClientRect();
      dragOffsetX = e.clientX - rect.left;
      dragOffsetY = e.clientY - rect.top;
      let initLeft = rect.left;
      let initTop = rect.top;
      if (panelEl.offsetWidth > 0 && Math.abs(rect.width - panelEl.offsetWidth) > 2) {
        const zoomScale = rect.width / panelEl.offsetWidth;
        if (zoomScale > 0.25 && zoomScale < 4 && Math.abs(zoomScale - 1) > 0.01) {
          initLeft = rect.left / zoomScale;
          initTop = rect.top / zoomScale;
        }
      }
      panelEl.style.left = `${initLeft}px`;
      panelEl.style.top = `${initTop}px`;
      panelEl.style.right = 'auto';
      if (dragShieldEl) dragShieldEl.classList.remove('vc-hidden');
      if (e.pointerId !== undefined) {
        panelPointerId = e.pointerId;
        try { header.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!isDraggingPanel || !panelEl) return;
      // Immediately release if left mouse button is no longer held down
      if (typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
        stopPanelDrag();
        return;
      }
      const rect = panelEl.getBoundingClientRect();
      const targetLeft = Math.max(8, Math.min(window.innerWidth - rect.width - 8, e.clientX - dragOffsetX));
      const targetTop = Math.max(8, Math.min(window.innerHeight - rect.height - 8, e.clientY - dragOffsetY));
      panelEl.style.left = `${targetLeft}px`;
      panelEl.style.top = `${targetTop}px`;

      // Compensate if page has CSS zoom on <html> or <body> (e.g. ivi.tv)
      const actual = panelEl.getBoundingClientRect();
      if (panelEl.offsetWidth > 0 && Math.abs(actual.width - panelEl.offsetWidth) > 2) {
        const zoomScale = actual.width / panelEl.offsetWidth;
        if (zoomScale > 0.25 && zoomScale < 4 && Math.abs(zoomScale - 1) > 0.01) {
          panelEl.style.left = `${targetLeft / zoomScale}px`;
          panelEl.style.top = `${targetTop / zoomScale}px`;
        }
      }
    }, true);

    window.addEventListener('pointerup', stopPanelDrag, true);
    window.addEventListener('pointercancel', stopPanelDrag, true);
    window.addEventListener('mouseup', stopPanelDrag, true);
    window.addEventListener('blur', stopPanelDrag);

    const syncOptionsDrawerVisibility = () => {
      byId('vc-video-info-top')?.classList.toggle('vc-hidden', !isAdvancedView);
      byId('vc-advanced-top')?.classList.toggle('vc-hidden', !(isAdvancedView && mode === 'fragment'));
      byId('vc-downloads-section')?.classList.toggle('vc-hidden', !isAdvancedView);
      if (!isAdvancedView) {
        isHistoryOpen = false;
        byId('vc-downloads-drawer')?.classList.add('vc-hidden');
        byId('vc-downloads-toggle-btn')?.classList.remove('vc-open');
        byId('vc-downloads-toggle-btn')?.setAttribute('aria-expanded', 'false');
      }
      const advBtn = byId('vc-advanced-toggle-btn');
      const advLbl = byId('vc-advanced-toggle-label');
      advBtn?.classList.toggle('vc-open', isAdvancedView);
      advBtn?.setAttribute('aria-expanded', isAdvancedView ? 'true' : 'false');
      if (advLbl) advLbl.textContent = isAdvancedView ? 'Hide options' : 'More options';
    };

    byId('vc-advanced-toggle-btn')?.addEventListener('click', () => {
      isAdvancedView = !isAdvancedView;
      syncOptionsDrawerVisibility();
      renderQualities();
      syncSlidersUI();
      syncCropInputsUI();
    });

    panelEl.querySelectorAll('.vc-mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const prevMode = mode;
        mode = tab.dataset.mode;
        if (mode === 'fragment' && prevMode !== 'fragment' && !userManuallyAdjustedSliders && videoDuration > 1) {
          const cur = getCurrentPlayerTime();
          const activeChap = findChapterAtTime(cur);
          if (activeChap && activeChap.endTime > activeChap.startTime) {
            startTime = activeChap.startTime;
            endTime = activeChap.endTime;
          } else {
            startTime = (cur > 0 && cur < videoDuration - 0.5) ? cur : 0;
            endTime = videoDuration;
          }
          lockedDuration = Math.max(0.1, endTime - startTime);
        }
        panelEl.querySelectorAll('.vc-mode-tab').forEach((t) => t.classList.toggle('vc-active', t === tab));
        byId('vc-fragment-box')?.classList.toggle('vc-expanded', mode === 'fragment');
        byId('vc-time-collapse')?.classList.toggle('vc-open', mode === 'fragment');
        byId('vc-preview-btn')?.classList.toggle('vc-hidden', mode !== 'fragment');
        byId('vc-frag-summary')?.classList.toggle('vc-full-mode', mode !== 'fragment');
        syncOptionsDrawerVisibility();
        renderQualities();
        syncSlidersUI();
        syncCropInputsUI();
        updateDownloadButtonLabel();
        mountMarkersOnProgressBar();
        broadcastStateToFrames();

        if (mode === 'screenshot') {
          captureScreenshotForCurrentVideo();
        }
      });
    });

    const cropToggleBtn = byId('vc-crop-toggle-btn');
    const inCropW = byId('vc-crop-width');
    const inCropH = byId('vc-crop-height');
    const cropResetBtn = byId('vc-crop-reset');

    cropToggleBtn?.addEventListener('click', () => {
      isCropEnabled = !isCropEnabled;
      syncCropInputsUI();
      mountMarkersOnProgressBar();
      broadcastStateToFrames();
    });

    const applyCropDimFromInputs = (axis) => {
      const { baseW, baseH } = getTargetBaseResolution();
      if (axis === 'w' && inCropW) {
        const raw = parseInt(inCropW.value, 10);
        if (Number.isFinite(raw) && raw > 0) {
          const clamped = Math.max(16, Math.min(baseW, Math.round(raw / 2) * 2));
          const newW = Math.max(0.05, Math.min(1, clamped / baseW));
          const centerX = cropRect.x + cropRect.w / 2;
          const newX = Math.max(0, Math.min(1 - newW, centerX - newW / 2));
          cropRect = { ...cropRect, x: newX, w: newW };
        }
      } else if (axis === 'h' && inCropH) {
        const raw = parseInt(inCropH.value, 10);
        if (Number.isFinite(raw) && raw > 0) {
          const clamped = Math.max(16, Math.min(baseH, Math.round(raw / 2) * 2));
          const newH = Math.max(0.05, Math.min(1, clamped / baseH));
          const centerY = cropRect.y + cropRect.h / 2;
          const newY = Math.max(0, Math.min(1 - newH, centerY - newH / 2));
          cropRect = { ...cropRect, y: newY, h: newH };
        }
      }
      updateCropBoxDOM();
      syncCropInputsUI();
      mountMarkersOnProgressBar();
      broadcastStateToFrames();
    };

    inCropW?.addEventListener('change', () => applyCropDimFromInputs('w'));
    inCropH?.addEventListener('change', () => applyCropDimFromInputs('h'));
    cropResetBtn?.addEventListener('click', () => {
      resetCropRect(true);
      mountMarkersOnProgressBar();
    });

    panelEl.querySelectorAll('[data-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        userManuallyAdjustedSliders = true;
        const [which, stepSpec] = (btn.dataset.step || '').split(':');
        const fps = Math.max(1, Math.round(activeVideoFps || 30));
        const isFrameStep = (stepSpec || '').endsWith('f');
        const stepCount = parseFloat(stepSpec) || 0;
        const frameSec = 1 / fps;

        const applyStep = (curVal) => {
          if (isFrameStep) {
            const curFrames = Math.round(curVal * fps);
            return Math.max(0, (curFrames + stepCount) / fps);
          }
          return Math.max(0, curVal + stepCount);
        };

        if (which === 'start') {
          setStartAndEndFromStart(applyStep(startTime), frameSec);
          seekActivePlayer(startTime, true);
        } else {
          setStartAndEndFromEnd(applyStep(endTime), frameSec);
          seekActivePlayer(endTime, true);
        }
        syncSlidersUI();
        broadcastStateToFrames();
      });
    });

    byId('vc-set-start-now')?.addEventListener('click', () => {
      userManuallyAdjustedSliders = true;
      const cur = getCurrentPlayerTime();
      setStartAndEndFromStart(cur, 0.5);
      syncSlidersUI();
      broadcastStateToFrames();
    });
    byId('vc-set-end-now')?.addEventListener('click', () => {
      userManuallyAdjustedSliders = true;
      const cur = getCurrentPlayerTime();
      setStartAndEndFromEnd(cur, 0.5);
      syncSlidersUI();
      broadcastStateToFrames();
    });

    const inStart = byId('vc-input-start');
    const inEnd = byId('vc-input-end');
    const inDur = byId('vc-input-duration');
    const lockDurBtn = byId('vc-lock-duration-btn');

    inStart?.addEventListener('change', () => {
      userManuallyAdjustedSliders = true;
      const val = parsePanelTimeInput(inStart.value);
      if (val !== null) {
        setStartAndEndFromStart(val, 0.1);
        seekActivePlayer(startTime, true);
      }
      syncSlidersUI();
      broadcastStateToFrames();
    });
    inEnd?.addEventListener('change', () => {
      userManuallyAdjustedSliders = true;
      const val = parsePanelTimeInput(inEnd.value);
      if (val !== null) {
        setStartAndEndFromEnd(val, 0.1);
        seekActivePlayer(endTime, true);
      }
      syncSlidersUI();
      broadcastStateToFrames();
    });
    inDur?.addEventListener('change', () => {
      userManuallyAdjustedSliders = true;
      const val = parsePanelTimeInput(inDur.value);
      if (val !== null) {
        const fps = Math.max(1, Math.round(activeVideoFps || 30));
        const dur = Math.max(1 / fps, Math.min(videoDuration, val));
        lockedDuration = dur;
        endTime = Math.min(videoDuration, startTime + dur);
        if (endTime - startTime < dur - 0.01) {
          startTime = Math.max(0, endTime - dur);
        }
      }
      syncSlidersUI();
      broadcastStateToFrames();
    });
    lockDurBtn?.addEventListener('click', () => {
      isDurationLocked = !isDurationLocked;
      if (isDurationLocked) {
        lockedDuration = Math.max(0.1, endTime - startTime);
      }
      syncSlidersUI();
      broadcastStateToFrames();
    });

    byId('vc-preview-btn')?.addEventListener('click', () => {
      const previewBtn = byId('vc-preview-btn');
      const v = findLocalVideo();
      const useRemote = shouldUseRemoteIframe(v);

      if (!useRemote && v) {
        if (isPreviewingLoop) {
          v.pause();
          isPreviewingLoop = false;
          if (previewBtn) previewBtn.textContent = '▶ Play';
        } else {
          lastInternalSeekAt = Date.now();
          v.currentTime = startTime;
          v.play().catch(() => {});
          isPreviewingLoop = true;
          if (previewBtn) previewBtn.textContent = '⏸ Stop';
        }
      } else {
        if (isPreviewingLoop) {
          relayToTab({ type: 'VC_IFRAME_CMD', cmd: 'pause' });
          isPreviewingLoop = false;
          if (previewBtn) previewBtn.textContent = '▶ Play';
        } else {
          relayToTab({ type: 'VC_IFRAME_CMD', cmd: 'preview', startTime, endTime });
          isPreviewingLoop = true;
          if (previewBtn) previewBtn.textContent = '⏸ Stop';
        }
      }
    });

    // Download Button
    byId('vc-download-btn')?.addEventListener('click', async () => {
      if (isDownloading) return;
      isDownloading = true;
      lastDownloadId = null;
      lastSavedFilePath = null;

      const dlBtn = byId('vc-download-btn');
      const progBox = byId('vc-progress-box');
      const progFill = byId('vc-progress-fill');
      const progStatus = byId('vc-progress-status');
      const revealBtn = byId('vc-reveal-btn');
      const cancelBtn = byId('vc-cancel-btn');
      const progActions = byId('vc-progress-actions');

      if (dlBtn) dlBtn.disabled = true;
      lastDownloadError = '';
      progBox?.classList.remove('vc-hidden');
      revealBtn?.classList.add('vc-hidden');
      cancelBtn?.classList.remove('vc-hidden');
      progActions?.classList.remove('vc-hidden');
      byId('vc-post-download-wrap')?.classList.add('vc-hidden');
      byId('vc-bug-drawer')?.classList.add('vc-hidden');
      byId('vc-report-bug-btn')?.classList.remove('vc-active');
      if (progFill) progFill.style.width = '3%';

      if (mode === 'screenshot') {
        cancelBtn?.classList.add('vc-hidden');
        progActions?.classList.add('vc-hidden');
        if (progStatus) progStatus.textContent = 'Preparing screenshot for download...';
        try {
          const v = findLocalVideo();
          const useRemote = shouldUseRemoteIframe(v);
          const targetH = (!selectedQuality?.audioOnly && selectedQuality?.height)
            ? selectedQuality.height
            : (availableQualities.find((q) => !q.audioOnly)?.height || 1080);
          const curTime = getCurrentPlayerTime();
          const videoKey = getVideoIdentityKey(v, useRemote);

          let shot = lastScreenshot;
          const isShotFresh = shot &&
            shot.videoKey === videoKey &&
            shot.height === targetH &&
            Math.abs((shot.time || 0) - curTime) <= 0.45 &&
            (shot.base64Png || shot.cachedFilePath);

          if (!isShotFresh) {
            shot = await captureScreenshotForCurrentVideo();
          }
          if (!shot || (!shot.base64Png && !shot.cachedFilePath)) {
            throw new Error(lastDownloadError || 'Failed to capture screenshot');
          }

          if (progFill) progFill.style.width = '85%';
          if (progStatus) progStatus.textContent = 'Select folder in Chrome save dialog...';

          const saveRes = await chrome.runtime.sendMessage({
            type: 'SAVE_SCREENSHOT',
            base64Png: shot.base64Png || '',
            cachedFilePath: shot.cachedFilePath || '',
            title: getVideoTitle(),
            height: shot.height || targetH,
            currentTime: shot.time ?? curTime
          });

          if (!saveRes?.ok) {
            throw new Error(saveRes?.error || 'Failed to save screenshot');
          }
        } catch (err) {
          isDownloading = false;
          lastDownloadError = err.message || 'Failed to save screenshot';
          if (dlBtn) dlBtn.disabled = false;
          if (progStatus) progStatus.textContent = `❌ Error: ${err.message}`;
          byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
        }
        return;
      }

      if (progStatus) progStatus.textContent = 'Preparing and downloading video...';

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'START_DOWNLOAD',
          url: getCleanVideoUrl(),
          videoSrc: selectedQuality?.streamUrl || getDirectVideoSrc(activeVideo) || remoteIframeState?.videoSrc || '',
          hasExactQualityStream: Boolean(selectedQuality?.hasExactStream),
          nativeVideoHeight: getActiveNativeVideoHeight(),
          extraStreams: collectAllKnownStreams(),
          title: getVideoTitle(),
          mode,
          startTime,
          endTime,
          height: selectedQuality.height,
          audioOnly: selectedQuality.audioOnly,
          isLive: isCurrentVideoLive(),
          preciseCut,
          crop: (mode === 'fragment' && isCropEnabled && !selectedQuality?.audioOnly && isCropActive()) ? { ...cropRect } : null,
          userAgent: navigator.userAgent
        });

        if (!res?.ok) {
          throw new Error(res?.error || 'Failed to start download');
        }
      } catch (err) {
        isDownloading = false;
        lastDownloadError = err.message || 'Failed to start download';
        if (dlBtn) dlBtn.disabled = false;
        cancelBtn?.classList.add('vc-hidden');
        progActions?.classList.add('vc-hidden');
        if (progStatus) progStatus.textContent = `❌ Error: ${err.message}`;
        byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
      }
    });

    byId('vc-cancel-btn')?.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'CANCEL_DOWNLOAD' });
      isDownloading = false;
      const dlBtn = byId('vc-download-btn');
      if (dlBtn) dlBtn.disabled = false;
      byId('vc-cancel-btn')?.classList.add('vc-hidden');
      byId('vc-progress-actions')?.classList.add('vc-hidden');
      const progStatus = byId('vc-progress-status');
      if (progStatus) progStatus.textContent = '⏹ Download cancelled';
    });

    byId('vc-reveal-btn')?.addEventListener('click', async () => {
      if (!lastSavedFilePath && lastDownloadId === null) return;
      await chrome.runtime.sendMessage({
        type: 'REVEAL_FILE',
        filePath: lastSavedFilePath,
        downloadId: lastDownloadId
      });
    });

    byId('vc-donate-btn')?.addEventListener('click', () => {
      window.open(DONATE_URL, '_blank', 'noopener,noreferrer');
    });

    byId('vc-report-bug-btn')?.addEventListener('click', () => {
      const drawer = byId('vc-bug-drawer');
      const btn = byId('vc-report-bug-btn');
      const statusEl = byId('vc-bug-status');
      if (!drawer) return;
      const willOpen = drawer.classList.contains('vc-hidden');
      drawer.classList.toggle('vc-hidden', !willOpen);
      btn?.classList.toggle('vc-active', willOpen);
      if (statusEl) statusEl.classList.add('vc-hidden');
      if (willOpen) {
        setTimeout(() => byId('vc-bug-input')?.focus(), 50);
      }
    });

    byId('vc-bug-close-btn')?.addEventListener('click', () => {
      byId('vc-bug-drawer')?.classList.add('vc-hidden');
      byId('vc-report-bug-btn')?.classList.remove('vc-active');
    });

    byId('vc-bug-send-btn')?.addEventListener('click', async () => {
      const sendBtn = byId('vc-bug-send-btn');
      const inputEl = byId('vc-bug-input');
      const statusEl = byId('vc-bug-status');
      if (!sendBtn || sendBtn.disabled) return;

      const comment = (inputEl?.value || '').trim();

      if (!comment && !lastDownloadError) {
        if (statusEl) {
          statusEl.style.color = '#fca5a5';
          statusEl.textContent = 'Please describe the issue first';
          statusEl.classList.remove('vc-hidden');
        }
        return;
      }

      sendBtn.disabled = true;
      sendBtn.textContent = '⏳ Sending...';
      if (statusEl) statusEl.classList.add('vc-hidden');

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'SEND_FEEDBACK',
          url: getCleanVideoUrl(),
          pageHref: window.location.href,
          title: getVideoTitle(),
          mode,
          startTime: formatTime(startTime),
          endTime: formatTime(endTime),
          quality: selectedQuality.audioOnly ? 'Audio Only (MP3)' : `${selectedQuality.height}p (${selectedQuality.container.toUpperCase()})`,
          tags: [],
          comment,
          lastError: lastDownloadError || ''
        });

        if (res?.ok) {
          if (statusEl) {
            statusEl.style.color = '#86efac';
            statusEl.textContent = '✅ Report & logs sent! Thank you!';
            statusEl.classList.remove('vc-hidden');
          }
          if (inputEl) inputEl.value = '';
          setTimeout(() => {
            byId('vc-bug-drawer')?.classList.add('vc-hidden');
            byId('vc-report-bug-btn')?.classList.remove('vc-active');
          }, 2200);
        } else {
          throw new Error(res?.error || 'Failed to send report');
        }
      } catch (err) {
        if (statusEl) {
          statusEl.style.color = '#fca5a5';
          statusEl.textContent = `❌ ${err.message}`;
          statusEl.classList.remove('vc-hidden');
        }
      } finally {
        sendBtn.disabled = false;
        sendBtn.textContent = '📨 Send Report';
      }
    });
  }

  function toggleUI(forceState) {
    const now = Date.now();
    if (typeof forceState !== 'boolean' && now - (window.__vcLastToggleAt || 0) < 350) {
      return;
    }
    window.__vcLastToggleAt = now;

    ensureUI();
    isOpen = typeof forceState === 'boolean' ? forceState : !isOpen;
    if (!IS_TOP_WINDOW) {
      remoteOpen = isOpen;
      relayToTab({ type: 'VC_SET_OPEN_FROM_IFRAME', isOpen });
    }
    panelEl.classList.toggle('vc-hidden', !isOpen);
    if (isOpen) {
      isAdvancedView = false;
      isHistoryOpen = false;
      byId('vc-downloads-section')?.classList.add('vc-hidden');
      byId('vc-downloads-drawer')?.classList.add('vc-hidden');
      byId('vc-downloads-toggle-btn')?.classList.remove('vc-open');
      byId('vc-downloads-toggle-btn')?.setAttribute('aria-expanded', 'false');
      byId('vc-video-info-top')?.classList.add('vc-hidden');
      byId('vc-advanced-top')?.classList.add('vc-hidden');
      byId('vc-settings-popover')?.classList.add('vc-hidden');
      byId('vc-settings-btn')?.classList.remove('vc-active');
      byId('vc-reveal-btn')?.classList.add('vc-hidden');
      const advBtn = byId('vc-advanced-toggle-btn');
      const advLbl = byId('vc-advanced-toggle-label');
      advBtn?.classList.remove('vc-open');
      advBtn?.setAttribute('aria-expanded', 'false');
      if (advLbl) advLbl.textContent = 'More options';
      renderQualities();
      promotePanelToTopLayer(panelEl);
      refreshVideoState();
      broadcastStateToFrames();
      fetchFormatsForCurrentVideo(false);
      refreshUpdateStatus();
    } else {
      byId('vc-settings-popover')?.classList.add('vc-hidden');
      byId('vc-settings-btn')?.classList.remove('vc-active');
      try {
        if (typeof panelEl?.hidePopover === 'function') panelEl.hidePopover();
      } catch (_) {}
      if (markersEl) markersEl.classList.add('vc-hidden');
      if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');
      if (cropOverlayEl) cropOverlayEl.classList.add('vc-hidden');
      broadcastStateToFrames();
      if (isPreviewingLoop) {
        if (activeVideo) activeVideo.pause();
        relayToTab({ type: 'VC_IFRAME_CMD', cmd: 'pause' });
        isPreviewingLoop = false;
      }
    }
  }

  const mainTimer = setInterval(() => {
    if (!isContextValid()) {
      clearInterval(mainTimer);
      return;
    }
    if (!isOpen && !remoteOpen) return;
    refreshVideoState();
  }, 200);

  window.addEventListener('resize', () => {
    if (!isContextValid()) return;
    lastExactBarRatio = null;
    if (isOpen || remoteOpen) mountMarkersOnProgressBar();
  });
  window.addEventListener('scroll', () => {
    if (!isContextValid()) return;
    if (isOpen || remoteOpen) mountMarkersOnProgressBar(true);
  }, { capture: true, passive: true });

  const handleFullscreenChange = () => {
    if (!isContextValid()) return;
    lastExactBarRatio = null;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!IS_TOP_WINDOW) {
      if (fsEl) {
        if (remoteOpen && !isOpen) {
          ensureUI();
          isOpen = true;
          panelEl?.classList.remove('vc-hidden');
          refreshVideoState();
          fetchFormatsForCurrentVideo(false);
        }
      } else if (isOpen) {
        isOpen = false;
        panelEl?.classList.add('vc-hidden');
      }
    }
    if (fsEl && videoHighlightEl) {
      videoHighlightEl.classList.add('vc-hidden');
    }
    if (isOpen || remoteOpen) {
      ensureMountedInOverlayRoot();
      mountMarkersOnProgressBar();
      setTimeout(() => {
        if (isContextValid() && (isOpen || remoteOpen)) {
          mountMarkersOnProgressBar();
        }
      }, 120);
    }
  };
  document.addEventListener('fullscreenchange', handleFullscreenChange, true);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange, true);

  // Automatic YouTube Chapter (Episode) selection:
  // - Clicking a chapter on the timeline, in the Chapters panel, or on a description timestamp selects that chapter.
  // - Dragging (scrubbing) YouTube's native timeline slider does NOT move the user's selected S/E fragment!
  let lastChapterClickAt = 0;
  let ytTimelinePointerDown = null;
  let ytLastTimelineDragAt = 0;

  if (window.location.hostname.includes('youtube.com')) {
    document.addEventListener('pointerdown', (e) => {
      if (!isContextValid() || draggingSlider) return;
      if (e.button !== undefined && e.button !== 0) return;
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('#vc-native-markers, #vc-clipper-panel, #vc-drag-shield, #vc-crop-overlay, #vc-flash-overlay')) return;

      const actualBar = getActiveYouTubeProgressBar();
      if (!actualBar) return;
      const barRect = actualBar.getBoundingClientRect();
      const onBarDOM = Boolean(target.closest('.ytp-progress-bar-container, .ytp-progress-bar, .ytp-scrubber-container'));
      const onBarCoords =
        barRect.width > 0 &&
        e.clientX >= barRect.left - 4 &&
        e.clientX <= barRect.right + 4 &&
        e.clientY >= barRect.top - 14 &&
        e.clientY <= barRect.bottom + 14;

      if (onBarDOM || onBarCoords) {
        ytTimelinePointerDown = { x: e.clientX, y: e.clientY, dragged: false };
      }
    }, true);

    window.addEventListener('pointermove', (e) => {
      if (!ytTimelinePointerDown) return;
      if (!ytTimelinePointerDown.dragged && Math.abs(e.clientX - ytTimelinePointerDown.x) > 5) {
        ytTimelinePointerDown.dragged = true;
        ytLastTimelineDragAt = Date.now();
      } else if (ytTimelinePointerDown.dragged) {
        ytLastTimelineDragAt = Date.now();
      }
    }, true);

    const endYtTimelinePointer = () => {
      if (!ytTimelinePointerDown) return;
      if (ytTimelinePointerDown.dragged) {
        ytLastTimelineDragAt = Date.now();
      }
      ytTimelinePointerDown = null;
    };
    window.addEventListener('pointerup', endYtTimelinePointer, true);
    window.addEventListener('pointercancel', endYtTimelinePointer, true);
  }

  const handleYouTubeChapterInteraction = (e) => {
    if (!isContextValid() || !window.location.hostname.includes('youtube.com')) return;
    if (draggingSlider) return;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('#vc-native-markers, #vc-clipper-panel, #vc-drag-shield, #vc-crop-overlay, #vc-flash-overlay')) return;

    const chapters = getYouTubeChapters();
    if (!chapters || chapters.length < 2) return;

    // Case 1: Clicked on or near the YouTube timeline bar (.ytp-progress-bar / .ytp-chapter-hover-container)
    const actualBar = getActiveYouTubeProgressBar();
    if (actualBar) {
      const barRect = actualBar.getBoundingClientRect();
      const clickedBarDOM = Boolean(target.closest('.ytp-progress-bar-container, .ytp-progress-bar, .ytp-scrubber-container'));
      const clickedBarCoords =
        barRect.width > 0 &&
        e.clientX >= barRect.left - 4 &&
        e.clientX <= barRect.right + 4 &&
        e.clientY >= barRect.top - 14 &&
        e.clientY <= barRect.bottom + 14;

      if (clickedBarDOM || clickedBarCoords) {
        // If user dragged/scrubbed YouTube's timeline slider (> 5px), keep their existing S/E fragment untouched!
        if (ytTimelinePointerDown?.dragged || (Date.now() - ytLastTimelineDragAt < 450)) return;
        let matchedChap = null;
        const allContainers = getYouTubeChapterContainers(actualBar);
        if (allContainers.length >= 2 && allContainers.length === chapters.length) {
          for (let i = 0; i < allContainers.length; i++) {
            const cRect = allContainers[i].getBoundingClientRect();
            if (e.clientX >= cRect.left - 1.5 && e.clientX <= cRect.right + 1.5) {
              matchedChap = chapters[i];
              break;
            }
          }
        }
        if (!matchedChap && barRect.width > 0) {
          const clickedSec = clientXToTimelineTime(e.clientX, barRect);
          matchedChap = findChapterAtTime(clickedSec, chapters);
        }
        if (matchedChap && matchedChap.endTime > matchedChap.startTime) {
          lastChapterClickAt = Date.now();
          startTime = Math.max(0, matchedChap.startTime);
          endTime = Math.min(videoDuration, matchedChap.endTime);
          syncSlidersUI();
          broadcastStateToFrames();
        }
        return;
      }
    }

    // Case 2: Clicked on a chapter card in YouTube's Chapters side panel (ytd-macro-markers-list-item-renderer)
    const macroItem = target.closest('ytd-macro-markers-list-item-renderer');
    if (macroItem) {
      const timeEl = macroItem.querySelector('#time');
      const sec = timeEl ? parseTimeInput((timeEl.textContent || '').trim()) : null;
      if (sec !== null) {
        const matchedChap = findChapterAtTime(sec + 0.1, chapters);
        if (matchedChap && matchedChap.endTime > matchedChap.startTime) {
          lastChapterClickAt = Date.now();
          startTime = Math.max(0, matchedChap.startTime);
          endTime = Math.min(videoDuration, matchedChap.endTime);
          syncSlidersUI();
          broadcastStateToFrames();
        }
      }
      return;
    }

    // Case 3: Clicked on a timestamp link in the description or comments (e.g. "20:25")
    const tsLink = target.closest('a');
    if (tsLink) {
      let sec = parseTimeInput((tsLink.textContent || '').trim());
      if (sec === null && tsLink.href) {
        const m = tsLink.href.match(/[?&]t=(\d+)s?/);
        if (m && m[1]) sec = Number(m[1]);
      }
      if (sec !== null) {
        const matchedChap = findChapterAtTime(sec + 0.1, chapters);
        if (matchedChap && matchedChap.endTime > matchedChap.startTime) {
          lastChapterClickAt = Date.now();
          startTime = Math.max(0, matchedChap.startTime);
          endTime = Math.min(videoDuration, matchedChap.endTime);
          syncSlidersUI();
          broadcastStateToFrames();
        }
      }
    }
  };

  // Listen only on 'click' (after mouseup finishes cleanly) so moving S/E handles never traps YouTube in scrubbing mode
  document.addEventListener('click', handleYouTubeChapterInteraction, true);

  // Also listen for native <video> seeking initiated by YouTube (e.g. keyboard chapter skip or chapter card),
  // but NEVER while the user is holding/dragging YouTube's native timeline slider!
  document.addEventListener('seeking', (e) => {
    if (!isContextValid() || !window.location.hostname.includes('youtube.com')) return;
    if (draggingSlider || ytTimelinePointerDown || (Date.now() - ytLastTimelineDragAt < 450)) return;
    // Ignore seeks triggered by our own slider drag, step buttons, or an already-handled chapter click
    if (Date.now() - lastInternalSeekAt < 400 || Date.now() - lastChapterClickAt < 650) return;
    const v = e.target;
    if (!v || v.tagName !== 'VIDEO' || !Number.isFinite(v.currentTime)) return;
    const chapters = getYouTubeChapters();
    if (!chapters || chapters.length < 2) return;
    const matchedChap = findChapterAtTime(v.currentTime + 0.05, chapters);
    if (matchedChap && matchedChap.endTime > matchedChap.startTime) {
      startTime = Math.max(0, matchedChap.startTime);
      endTime = Math.min(videoDuration, matchedChap.endTime);
      syncSlidersUI();
      broadcastStateToFrames();
    }
  }, true);

  window.addEventListener('keydown', async (e) => {
    if (!isContextValid()) return;
    const rawKey = typeof e.key === 'string' ? e.key : '';
    const rawCode = typeof e.code === 'string' ? e.code : '';
    if (!rawKey && !rawCode) return;
    if (isRecordingHotkey) {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(rawKey)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const parts = [];
      if (e.ctrlKey) parts.push('Ctrl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      const keyName = rawCode.startsWith('Key') ? rawCode.slice(3) : rawKey.toUpperCase();
      parts.push(keyName);

      currentHotkey = {
        code: rawCode,
        key: rawKey,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        label: parts.join('+')
      };
      isRecordingHotkey = false;
      updateHotkeyButtonText();
      try {
        await chrome.storage.local.set({ vcHotkeyV2: currentHotkey });
      } catch (_) {}
      return;
    }

    const matchCode = (rawCode && rawCode === currentHotkey.code) || (rawKey && rawKey.toUpperCase() === String(currentHotkey.key || '').toUpperCase());
    const matchMods =
      Boolean(e.shiftKey) === Boolean(currentHotkey.shiftKey) &&
      Boolean(e.ctrlKey) === Boolean(currentHotkey.ctrlKey) &&
      Boolean(e.altKey) === Boolean(currentHotkey.altKey);

    if (matchCode && matchMods) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      suppressContextMenuUntil = Date.now() + 1500;
      hotkeyActiveDown = true;

      if (!e.repeat) {
        const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
        if (!IS_TOP_WINDOW && !fsEl) {
          relayToTab({ type: 'VC_TOGGLE_FROM_IFRAME' });
        } else {
          toggleUI();
        }
      }
    }
  }, true);

  window.addEventListener('keyup', (e) => {
    if (!isContextValid()) return;
    const rawKey = typeof e.key === 'string' ? e.key : '';
    const rawCode = typeof e.code === 'string' ? e.code : '';
    const matchCode = (rawCode && rawCode === currentHotkey.code) || (rawKey && rawKey.toUpperCase() === String(currentHotkey.key || '').toUpperCase());
    if (hotkeyActiveDown || matchCode) {
      if (matchCode) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        suppressContextMenuUntil = Date.now() + 1200;
        hotkeyActiveDown = false;
      }
    }
  }, true);

  window.addEventListener('contextmenu', (e) => {
    if (!isContextValid()) return;
    if (hotkeyActiveDown || Date.now() < suppressContextMenuUntil) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);

  chrome.runtime.onMessage.addListener((msg) => {
    if (!isContextValid()) return;

    if (msg.type === 'TOGGLE_CLIPPER_UI' || msg.type === 'VC_TOGGLE_FROM_IFRAME') {
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (IS_TOP_WINDOW && (!fsEl || fsEl.tagName !== 'IFRAME')) {
        toggleUI();
      } else if (!IS_TOP_WINDOW && fsEl) {
        toggleUI();
      }
      return;
    }

    if (msg.type === 'VC_SET_OPEN_FROM_IFRAME' && IS_TOP_WINDOW) {
      isOpen = Boolean(msg.isOpen);
      if (panelEl) {
        panelEl.classList.toggle('vc-hidden', !isOpen);
      } else if (isOpen) {
        ensureUI();
        panelEl?.classList.remove('vc-hidden');
      }
      if (!isOpen) {
        if (markersEl) markersEl.classList.add('vc-hidden');
        if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');
        if (cropOverlayEl) cropOverlayEl.classList.add('vc-hidden');
      }
      broadcastStateToFrames();
      return;
    }

    if (msg.type === 'VC_IFRAME_VIDEO_STATE' && IS_TOP_WINDOW) {
      const fId = msg.senderFrameId ?? -1;
      remoteFramesMap.set(fId, {
        ...msg,
        senderFrameId: fId,
        updatedAt: Date.now()
      });
      pickBestRemoteIframeState();
      return;
    }

    if (msg.type === 'VC_PREVIEW_ENDED_FROM_IFRAME' && IS_TOP_WINDOW) {
      isPreviewingLoop = false;
      const previewBtn = byId('vc-preview-btn');
      if (previewBtn) previewBtn.textContent = '▶ Play';
      return;
    }

    if (msg.type === 'VC_SYNC_STATE' && !IS_TOP_WINDOW) {
      remoteOpen = Boolean(msg.remoteOpen);
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (fsEl && isOpen !== remoteOpen) {
        isOpen = remoteOpen;
        if (panelEl) panelEl.classList.toggle('vc-hidden', !isOpen);
      }
      if (typeof msg.activeIframeId === 'number') activeIframeId = msg.activeIframeId;
      mode = msg.mode || 'fragment';
      if (typeof msg.startTime === 'number') startTime = msg.startTime;
      if (typeof msg.endTime === 'number') endTime = msg.endTime;
      if (typeof msg.videoDuration === 'number' && msg.videoDuration > 0) videoDuration = msg.videoDuration;
      if (typeof msg.isDurationLocked === 'boolean') isDurationLocked = msg.isDurationLocked;
      if (typeof msg.lockedDuration === 'number' && msg.lockedDuration > 0) lockedDuration = msg.lockedDuration;
      if (typeof msg.audioOnly === 'boolean') remoteAudioOnly = msg.audioOnly;
      if (typeof msg.isCropEnabled === 'boolean') isCropEnabled = msg.isCropEnabled;
      if (msg.cropRect && typeof msg.cropRect.w === 'number' && typeof msg.cropRect.h === 'number') {
        cropRect = {
          x: Number(msg.cropRect.x) || 0,
          y: Number(msg.cropRect.y) || 0,
          w: Number(msg.cropRect.w) || 1,
          h: Number(msg.cropRect.h) || 1
        };
      }

      const v = findLocalVideo();
      const isAllowedFrame = (activeIframeId === null || myFrameId === -1 || activeIframeId === myFrameId);
      if (v && (remoteOpen || isOpen) && isAllowedFrame) {
        ensureMarkersOnly();
        mountMarkersOnProgressBar();
        syncSlidersUI();
      } else {
        if (markersEl) markersEl.classList.add('vc-hidden');
        if (videoHighlightEl) videoHighlightEl.classList.add('vc-hidden');
        if (cropOverlayEl) cropOverlayEl.classList.add('vc-hidden');
      }
      return;
    }

    if (msg.type === 'VC_SLIDER_MOVED_FROM_IFRAME' && IS_TOP_WINDOW) {
      if (typeof msg.startTime === 'number') startTime = msg.startTime;
      if (typeof msg.endTime === 'number') endTime = msg.endTime;
      if (typeof msg.videoDuration === 'number' && msg.videoDuration > 0) videoDuration = msg.videoDuration;
      syncSlidersUI();
      return;
    }

    if (msg.type === 'VC_CROP_MOVED_FROM_IFRAME' && IS_TOP_WINDOW) {
      if (msg.cropRect && typeof msg.cropRect.w === 'number' && typeof msg.cropRect.h === 'number') {
        cropRect = {
          x: Number(msg.cropRect.x) || 0,
          y: Number(msg.cropRect.y) || 0,
          w: Number(msg.cropRect.w) || 1,
          h: Number(msg.cropRect.h) || 1
        };
        syncCropInputsUI();
      }
      return;
    }

    if (msg.type === 'VC_IFRAME_CMD' && !IS_TOP_WINDOW) {
      const v = findLocalVideo();
      if (!v) return;
      if (msg.cmd === 'seek' && typeof msg.time === 'number') {
        applySafeSeekToVideoElement(v, msg.time);
      } else if (msg.cmd === 'preview' && typeof msg.startTime === 'number' && typeof msg.endTime === 'number') {
        try {
          startTime = msg.startTime;
          endTime = msg.endTime;
          isPreviewingLoop = true;
          v.currentTime = startTime;
          v.play().catch(() => {});
        } catch (_) {}
      } else if (msg.cmd === 'pause') {
        isPreviewingLoop = false;
        try { v.pause(); } catch (_) {}
      } else if (msg.cmd === 'flash') {
        triggerCameraFlash(msg.toastText || '📸 Screenshot copied to clipboard');
      }
      return;
    }

    if (msg.type === 'DOWNLOAD_EVENT' && msg.event) {
      const ev = msg.event;
      const dlBtn = byId('vc-download-btn');
      const progBox = byId('vc-progress-box');
      const progFill = byId('vc-progress-fill');
      const progStatus = byId('vc-progress-status');
      const revealBtn = byId('vc-reveal-btn');
      const cancelBtn = byId('vc-cancel-btn');
      const progActions = byId('vc-progress-actions');

      if (!progStatus) return;
      progBox?.classList.remove('vc-hidden');

      if (ev.type === 'progress') {
        if (progFill) progFill.style.width = `${ev.percent || 5}%`;
        progStatus.textContent = ev.stage || `Downloading: ${ev.percent}%`;
      } else if (ev.type === 'complete') {
        isDownloading = false;
        lastDownloadId = ev.downloadId !== undefined ? ev.downloadId : null;
        lastSavedFilePath = ev.savedFilePath || null;
        lastDownloadError = '';
        if (dlBtn) dlBtn.disabled = false;
        if (progFill) progFill.style.width = '100%';
        const mediaLabel = mode === 'screenshot' ? 'Screenshot' : (selectedQuality?.audioOnly ? 'Audio' : 'Video');
        if (mode !== 'screenshot' && !ev.cropped && ev.actualHeight && ev.requestedHeight && ev.actualHeight < ev.requestedHeight) {
          progStatus.textContent = `✅ Video saved as ${ev.actualHeight}p (max available)`;
        } else {
          progStatus.textContent = `✅ ${mediaLabel} successfully downloaded`;
        }
        revealBtn?.classList.remove('vc-hidden');
        cancelBtn?.classList.add('vc-hidden');
        progActions?.classList.add('vc-hidden');
        byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
        if (isHistoryOpen) refreshDownloadHistory();
      } else if (ev.type === 'cancelled') {
        if (!isDownloading && (lastDownloadId !== null || lastSavedFilePath)) return;
        isDownloading = false;
        if (dlBtn) dlBtn.disabled = false;
        if (progFill) progFill.style.width = '0%';
        progStatus.textContent = `⏹ ${ev.message || 'Cancelled'}`;
        cancelBtn?.classList.add('vc-hidden');
        progActions?.classList.add('vc-hidden');
        byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
      } else if (ev.type === 'error') {
        isDownloading = false;
        lastDownloadError = ev.error || 'Unknown error';
        if (dlBtn) dlBtn.disabled = false;
        progStatus.textContent = `❌ Error: ${ev.error || 'Unknown error'}`;
        cancelBtn?.classList.add('vc-hidden');
        progActions?.classList.add('vc-hidden');
        byId('vc-post-download-wrap')?.classList.remove('vc-hidden');
      }
    }
  });
})();
