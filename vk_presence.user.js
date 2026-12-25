// ==UserScript==
// @name         VK Музыка → Discord Rich Presence
// @namespace    local.vk.discord.presence
// @version      1.0.0
// @description  Передаёт текущий трек VK Музыки в локальный Discord RPC-мост.
// @match        https://vk.com/*
// @match        https://*.vk.com/*
// @match        https://vk.ru/*
// @match        https://*.vk.ru/*
// @match        https://music.vk.com/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      127.0.0.1
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
    'use strict';

    const BRIDGE_URL = 'http://127.0.0.1:17321/presence';
    // Должен совпадать с BRIDGE_TOKEN в vk_discord_bridge.pyw.
    const BRIDGE_TOKEN = 'ВСТАВЬТЕ_СЮДА_APPLICATION_ID';
    const HEARTBEAT_MS = 3000;

    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const tabId = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

    let wasPlaying = false;
    let lastPostAt = 0;

    const PLAYER_ROOT_SELECTORS = [
        '.audio_page_player2',
        '.audio_page_player',
        '.top_audio_player',
        '.top_audio_player_wrap',
        '[class*="audio_page_player"]'
    ];

    const TITLE_SELECTORS = [
        '.audio_page_player_title_song',
        '.audio_page_player2 .audio_page_player_title_song',
        '.audio_page_player .audio_page_player_title_song',
        '[data-testid="player-title"]'
    ];

    const ARTIST_SELECTORS = [
        '.audio_page_player_title_performer',
        '.audio_page_player2 .audio_page_player_title_performer',
        '.audio_page_player .audio_page_player_title_performer',
        '[data-testid="player-artist"]'
    ];

    function getPlayerRoot() {
        for (const selector of PLAYER_ROOT_SELECTORS) {
            const el = document.querySelector(selector);
            if (el) return el;
        }
        return null;
    }

    function firstText(root, selectors) {
        if (!root) return '';
        for (const selector of selectors) {
            const el = root.querySelector(selector);
            const value = el?.textContent?.replace(/\s+/g, ' ').trim();
            if (value) return value;
        }
        return '';
    }

    function parseClock(value) {
        const match = String(value || '').trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
        if (!match) return null;
        const hours = Number(match[1] || 0);
        const minutes = Number(match[2]);
        const seconds = Number(match[3]);
        return hours * 3600 + minutes * 60 + seconds;
    }

    function getMediaElement() {
        const candidates = [...document.querySelectorAll('audio, video')]
            .filter(el => Number.isFinite(el.duration) && el.duration > 0);
        return candidates.find(el => !el.paused && !el.ended) || candidates[0] || null;
    }

    function readUiTimes(root) {
        if (!root) return { current: 0, duration: 0 };

        const currentSelectors = [
            '[class*="time_current"]',
            '[class*="time_elapsed"]',
            '[class*="current_time"]'
        ];
        const durationSelectors = [
            '[class*="time_total"]',
            '[class*="time_duration"]',
            '[class*="duration"]'
        ];

        let current = null;
        let duration = null;
        for (const selector of currentSelectors) {
            const value = parseClock(root.querySelector(selector)?.textContent);
            if (value !== null) { current = value; break; }
        }
        for (const selector of durationSelectors) {
            const value = parseClock(root.querySelector(selector)?.textContent);
            if (value !== null) { duration = value; break; }
        }

        if (current === null || duration === null) {
            const leafTimes = [...root.querySelectorAll('span, div')]
                .filter(el => el.children.length === 0)
                .map(el => parseClock(el.textContent))
                .filter(value => value !== null);
            const unique = [...new Set(leafTimes)];
            if (unique.length >= 2) {
                if (current === null) current = unique[0];
                if (duration === null) duration = unique[unique.length - 1];
            }
        }

        return {
            current: Math.max(0, current || 0),
            duration: Math.max(0, duration || 0)
        };
    }

    function readCover(root, metadata) {
        const artwork = metadata?.artwork;
        if (Array.isArray(artwork) && artwork.length) {
            const item = [...artwork].sort((a, b) => {
                const area = x => Number.parseInt(x.sizes?.split('x')[0] || '0', 10);
                return area(b) - area(a);
            })[0];
            if (item?.src?.startsWith('https://')) return item.src;
        }

        if (!root) return '';
        const images = [...root.querySelectorAll('img')]
            .filter(img => img.currentSrc || img.src)
            .sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
        const imageUrl = images[0]?.currentSrc || images[0]?.src || '';
        if (imageUrl.startsWith('https://')) return imageUrl;

        const backgroundElements = [root, ...root.querySelectorAll('[style*="background"]')];
        for (const el of backgroundElements) {
            const bg = getComputedStyle(el).backgroundImage;
            const match = bg?.match(/url\(["']?(https:\/\/[^"')]+)["']?\)/i);
            if (match) return match[1];
        }
        return '';
    }

    function isVisible(el) {
        if (!el) return false;
        const style = getComputedStyle(el);
        return style.display !== 'none'
            && style.visibility !== 'hidden'
            && Number(style.opacity || 1) > 0
            && el.getClientRects().length > 0;
    }

    function domSaysPlaying(root) {
        if (!root) return false;
        const pauseIcons = root.querySelectorAll('.audio_page_player_icon--pause');
        if ([...pauseIcons].some(isVisible)) return true;
        const playIcons = root.querySelectorAll('.audio_page_player_icon--play');
        if ([...playIcons].some(isVisible)) return false;

        const labels = [...root.querySelectorAll('[aria-label], [title]')]
            .map(el => `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase());
        return labels.some(label => /pause|пауза|приостановить/.test(label));
    }

    function readTrack() {
        const root = getPlayerRoot();
        const mediaSession = pageWindow.navigator?.mediaSession;
        const metadata = mediaSession?.metadata;
        const media = getMediaElement();

        const title = firstText(root, TITLE_SELECTORS) || metadata?.title || '';
        const artist = firstText(root, ARTIST_SELECTORS) || metadata?.artist || '';
        const cover = readCover(root, metadata);

        let playing;
        if (media && !media.paused && !media.ended) {
            playing = true;
        } else if (mediaSession?.playbackState === 'playing') {
            playing = true;
        } else if (mediaSession?.playbackState === 'paused') {
            playing = false;
        } else {
            // Some pages expose an idle/paused media element while VK's own
            // custom player state is reflected by its play/pause button.
            playing = domSaysPlaying(root);
        }

        let current = 0;
        let duration = 0;
        if (media) {
            current = Number.isFinite(media.currentTime) ? media.currentTime : 0;
            duration = Number.isFinite(media.duration) ? media.duration : 0;
        } else {
            ({ current, duration } = readUiTimes(root));
        }

        if (duration > 0) current = Math.min(current, duration);
        return { title: String(title).trim(), artist: String(artist).trim(), cover, current, duration, playing };
    }

    function post(payload, force = false) {
        const now = Date.now();
        if (!force && now - lastPostAt < HEARTBEAT_MS - 250) return;
        lastPostAt = now;

        GM_xmlhttpRequest({
            method: 'POST',
            url: BRIDGE_URL,
            headers: {
                'Content-Type': 'application/json',
                'X-Bridge-Token': BRIDGE_TOKEN
            },
            data: JSON.stringify({ ...payload, tab_id: tabId }),
            timeout: 2500,
            onerror: () => console.debug('[VK Discord Presence] Локальный мост недоступен.'),
            ontimeout: () => console.debug('[VK Discord Presence] Тайм-аут локального моста.')
        });
    }

    function clearThisTab() {
        if (!wasPlaying) return;
        wasPlaying = false;
        post({ playing: false }, true);
    }

    function poll() {
        const track = readTrack();
        if (!track.playing || !track.title) {
            clearThisTab();
            return;
        }

        wasPlaying = true;
        post({
            playing: true,
            title: track.title,
            artist: track.artist || 'Неизвестный исполнитель',
            cover: track.cover,
            current: track.current,
            duration: track.duration
        });
    }

    window.addEventListener('pagehide', clearThisTab, { capture: true });
    window.addEventListener('beforeunload', clearThisTab, { capture: true });

    poll();
    window.setInterval(poll, HEARTBEAT_MS);
    console.info('[VK Discord Presence] Userscript запущен.');
})();
