import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, FlatList, Image, Modal, Platform, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useEventListener } from 'expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useVideoPlayer, VideoView } from 'expo-video';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { videoTheme } from '../constants/videoTheme';
import { HomeButton } from '../components/HomeButton';
import { avoidStreamHost, forgetStream, resolveDownloadStream, resolveStream, type ResolvedStream } from '../services/videoSearch/playback';
import { isPlaylist, noteProviderMessage, sweepProviders } from '../services/videoSearch/sources';
import { openDecks, shuffleShelf, type Deck, type DeckItem } from '../services/decks';

import {
  cancelDownload,
  deleteSaved,
  downloadStates,
  formatDuration,
  formatSize,
  isDirectMediaUrl,
  loadSaved,
  loadVideoPrefs,
  loadVideoItem,
  queueDownloads,
  savedUri,
  saveVideoPrefs,
  searchVideos,
  subscribeDownloads,
  type DownloadState,
  type Episode,
  type SavedVideo,
  type VideoItem,
  type VideoSource,
  type SearchMode,
  type VideoResult,
  type Want,
} from '../services/archiveVideo';

type Tab = 'search' | 'saved';
// `needsStream` marks a row whose URI is a frontside player page: the stream is read out of it in
// the hidden browser first, and only then handed to the app's own player. `show`/`season`/`episode`
// say which episode this is, so the same one can be looked for on another site when this one has
// nothing to play.
type Track = {
  key: string;
  title: string;
  uri: string;
  needsStream?: boolean;
  show?: string;
  season?: number | null;
  episode?: number | null;
};
// One list, both kinds: films and shows are searched together and each row says which it is.
//
// The screen is one search bar over TMDB. The other directories are still in the app and still work, but
// they answer slowly and worse, so they are not offered as choices on the way to a film: Frontsideo is
// reached by picking a result that came from it, and the Archive/Commons code stays for anything that
// still asks for it.
// The directories a search can look in, in the order they answer: the catalogue first, then live, then the
// two archives. Frontsideo is gone — it answered slowly and worse than all four.
const DIRECTORIES: { key: VideoSource; label: string; hint: string }[] = [
  { key: 'moviebox', label: 'TMDB', hint: 'Films and shows, with posters and every episode' },
  { key: 'live', label: 'Live channels', hint: 'Free live TV, browsed rather than searched' },
  { key: 'archive', label: 'Internet Archive', hint: 'Public-domain films and old television' },
  { key: 'commons', label: 'Wikimedia Commons', hint: 'Freely licensed video' },
];

const DIRECTORY_LABEL: Record<string, string> = {
  moviebox: 'TMDB',
  live: 'Live',
  archive: 'Archive',
  commons: 'Commons',
};

const PLACEHOLDERS: Record<string, string> = {
  moviebox: 'Search movies & shows',
  live: 'Filter channels',
  archive: 'Search the Internet Archive',
  commons: 'Search Wikimedia Commons',
};

type Row = { type: 'season'; season: number | null; eps: Episode[] } | { type: 'ep'; ep: Episode };
// Search results, grouped by the site that listed them.
type ResultRow = { type: 'site'; name: string; count: number } | { type: 'result'; r: VideoResult };

function hostOfUrl(url: string): string {
  const m = url.match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

// True when the two hosts are the same site (including sub-domains).
function sameSite(a: string, b: string): boolean {
  if (!a || !b) return true;
  return a === b || a.endsWith('.' + b) || b.endsWith('.' + a);
}

type PlayerProbe = {
  video: boolean;
  playing: boolean;
  ready: number;
  frames: number;
  text: string;
  needsVerify: boolean;
  verified: boolean;
};

// Runs inside the in-app player page to answer "is this source actually working?".
// A same-origin player exposes its <video>, which is the real signal. Embed providers put the video
// in a cross-origin iframe we cannot inspect, so `frames` is all we get for those. `needsVerify`
// spots a Cloudflare Turnstile / captcha token that the person still has to tick.
const PLAYER_PROBE_JS = `() => {
  const vids = Array.from(document.querySelectorAll('video'));
  const playing = vids.some((v) => !v.paused && v.currentTime > 0.25);
  const ready = vids.reduce((n, v) => Math.max(n, v.readyState | 0), 0);
  const text = (document.body ? document.body.innerText : '').slice(0, 600).toLowerCase();
  const token = document.querySelector('input[name="cf-turnstile-response"], input[name="cap-token"]');
  const verified = !!(token && String(token.value || '').length > 0);
  const widget = verified ? null : document.querySelector(
    'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [id*="cf-turnstile"], input[name="cf-turnstile-response"], input[name="cap-token"]'
  );
  return {
    video: vids.length > 0, playing, ready, frames: document.querySelectorAll('iframe').length, text,
    needsVerify: !!widget, verified,
  };
}`;

// How long a source gets before it is treated as stuck. Embeds we cannot inspect get longer.
const SOURCE_LOAD_TIMEOUT_MS = 15000;
const EMBED_GRACE_MS = 25000;

function epLabel(season: number | null, episode: number | null): string {
  if (season != null && episode != null) return 'S' + season + ' E' + episode;
  if (episode != null) return 'E' + episode;
  return '';
}

/**
 * An episode's release date, absolute: "15 Feb 1988". A relative "36 years ago" is noise in an episode
 * list, and the exact day is what distinguishes a special from a regular episode.
 */
function shortDate(value: string | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const parsed = new Date(raw.length === 4 ? raw + '-01-01' : raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  try {
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(parsed);
  } catch {
    return raw;
  }
}

// Archive and Commons links point straight at a media file, which the native player can open.
// Frontside links are player/embed pages with no media extension: those run in a browser.

export default function VideosScreen() {
  
  // Everything that is actually video — the stage, the cards, the artwork — uses the Videos template,
  // because a beige field is a paper metaphor and it mutes a poster.
  const vt = videoTheme();
  const insets = useSafeAreaInsets();

  const [tab, setTab] = useState<Tab>('search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<VideoResult[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<SearchMode>("title");
  // The catalogue is the default because it answers with no browser and no key: cards with pictures and
  // the whole season list. Frontsideo stays for the cases it cannot cover.
  const [source, setSource] = useState<VideoSource>('moviebox');
  // Both kinds are searched together and no filter is offered: a TMDB search returns films and shows, and
  // each row already says which it is.
  const want: Want = 'any';
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // The home shelves: the screen opens onto content rather than onto a menu (VIDEOS-HOME-SPEC.md).
  // Two of them, one per kind: twenty shows and twenty films.
  const [decks, setDecks] = useState<Deck[]>([]);
  const [deckLoading, setDeckLoading] = useState(true);
  // The directory sheet, opened from the trailing segment of the search bar.
  const [pickerOpen, setPickerOpen] = useState(false);
  const searchId = useRef(0);

  const [item, setItem] = useState<VideoItem | null>(null);
  const [itemLoading, setItemLoading] = useState(false);
  const [itemError, setItemError] = useState('');
  const [descOpen, setDescOpen] = useState(false);

  // What is playing, and the episodes around it so the next one can start by itself.
  const [playlist, setPlaylist] = useState<{ tracks: Track[]; index: number } | null>(null);
  const nowPlaying = playlist ? playlist.tracks[playlist.index] : null;
  const hasNext = !!playlist && playlist.index + 1 < playlist.tracks.length;
  const [autoplay, setAutoplay] = useState(true);
  const player = useVideoPlayer(null);
  // Set when a new video should start as soon as it has loaded; a play() sent while it is
  // still loading can be dropped.
  const [wantPlay, setWantPlay] = useState(false);
  // Embeds and provider pages are ordinary web pages, not media files, so they are opened in an
  // in-app WebView instead of the native player.
  const [webPage, setWebPage] = useState<string | null>(null);
  // While a frontside player page is being turned into a stream, so the wait is visible.
  const [resolving, setResolving] = useState('');
  // Whether the current web source ever started playing; drives the fallback to the next source.
  const [webState, setWebState] = useState<'loading' | 'playing' | 'stalled' | 'verify'>('loading');
  const playerWebRef = useRef<WebView<{}>>(null);
  // Bumped whenever playback is started or stopped, so a slow stream lookup cannot start playing
  // after the person has already closed the player.
  const playToken = useRef(0);
  const probeSeq = useRef(0);
  const probeWaiters = useRef(new Map<string, (state: PlayerProbe | null) => void>());
  // Pages whose stream was refused once and re-read. These CDNs answer 429 to a burst (the hidden
  // browser has just fetched the same file), and a fresh capture comes back with a new signature.
  const reread = useRef(new Set<string>());
  // The last stream handed to the player, so a refusal can name the host, and the provider behind it so
  // the health layer learns which one refused.
  const lastStream = useRef('');
  const lastProvider = useRef('');

  // Which stream the audio language has already been settled for, so it is decided once per stream rather
  // than on every status event.
  const audioSettledFor = useRef('');

  /**
   * English audio, chosen rather than hoped for.
   *
   * Many of these streams carry several audio tracks and start on whichever one the provider lists first.
   * The player exposes them as `availableAudioTracks`, so the English one can be selected outright. When a
   * stream has tracks but none of them is English, the person is told once — silently playing a language
   * they do not speak is worse than a pop-up.
   *
   * A stream that declares no tracks at all says nothing: that is one track, undivided, and raising a
   * warning about it would be noise on every single play.
   */
  function settleAudioLanguage(retried = false) {
    const uri = lastStream.current;
    if (!uri || audioSettledFor.current === uri) return;
    let tracks: { language?: string; label?: string }[] = [];
    try {
      tracks = (player.availableAudioTracks ?? []) as { language?: string; label?: string }[];
    } catch {
      return;
    }
    if (tracks.length === 0) {
      // HLS fills its track list a moment after it reports ready; one retry covers that.
      if (!retried) setTimeout(() => settleAudioLanguage(true), 1500);
      else audioSettledFor.current = uri;
      return;
    }
    audioSettledFor.current = uri;
    const isEnglish = (t: { language?: string; label?: string }) =>
      /^(en|eng)([-_]|$)/i.test(String(t.language ?? '')) || /english/i.test(String(t.label ?? ''));
    const english = tracks.find(isEnglish);
    if (english) {
      try {
        player.audioTrack = english as never;
        console.log('[player] audio set to ' + (english.label || english.language || 'English'));
      } catch {
        // The player refused the track object; leaving the default is not a failure worth reporting.
      }
      return;
    }
    const offered = [...new Set(tracks.map((t) => String(t.label || t.language || '').trim()).filter(Boolean))];
    Alert.alert(
      'No English audio',
      'This source only offers ' +
        (offered.length ? offered.join(', ') : 'another language') +
        '. Try a different episode or another title.',
    );
  }

  useEventListener(player, 'statusChange', ({ status, error }) => {
    if (status === 'error') {
      // The stream was captured, so a failure here is the CDN refusing the app's own player.
      console.log('[player] error on ' + (nowPlaying?.uri ?? 'no track') + ': ' + (error?.message || 'no message'));
    }
    if (status === 'readyToPlay') {
      settleAudioLanguage();
    }
    if (status === 'readyToPlay' && wantPlay) {
      setWantPlay(false);
      player.play();
    }
    // A stream read out of a site can still be refused by its CDN: an expired signature, a hotlink
    // check, or a rate limit because the hidden browser fetched the same file moments ago. Reading it
    // again gets a new signature, so try that once before giving up on the app's own player.
    if (status === 'error' && nowPlaying?.needsStream && !webPage) {
      const uri = nowPlaying.uri;
      forgetStream(uri);
      // Name the host that refused us: re-reading the same CDN would only be throttled again, so the
      // next capture should come from a different provider. The provider itself is recorded as failing
      // by message, which is what quarantines it for the next attempt.
      const badHost = hostOfUrl(lastStream.current);
      if (badHost) avoidStreamHost(badHost);
      if (lastProvider.current) noteProviderMessage(lastProvider.current, String(error?.message ?? 'refused'));
      const tracks = playlist?.tracks;
      const index = playlist?.index ?? 0;
      if (tracks && !reread.current.has(uri)) {
        reread.current.add(uri);
        console.log('[play] stream refused; reading it again once ' + uri);
        setWantPlay(false);
        setResolving('Trying another source…');
        // A rate limit is per second, so give it a moment before asking for a different provider.
        const mine = playToken.current;
        setTimeout(() => {
          if (playToken.current === mine) void play(tracks, index);
        }, 1800);
        return;
      }
      // A second provider refused it too. No website is opened for this: the person is told, and the
      // player stops, rather than being left to drive a site's own page by hand.
      console.log('[play] another source refused it too; stopping ' + uri);
      stopPlaying();
    }
  });

  // A captured stream can be accepted by the player and then never run, because the CDN refuses the
  // segments rather than the playlist. Say whether it actually started, not just whether it loaded.
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (isPlaying && nowPlaying?.needsStream) console.log('[play] stream is playing');
  });

  useEffect(() => {
    let alive = true;
    loadVideoPrefs().then((p) => alive && setAutoplay(p.autoplay));
    // The shelves are chosen per mount, never per render, so scrolling or opening the player cannot
    // change them.
    void openDecks()
      .then((found) => {
        if (!alive) return;
        setDecks(found);
        setDeckLoading(false);
      })
      .catch(() => alive && setDeckLoading(false));
    // Sweep the provider registry once per launch, in the background: two fixtures per provider, a few
    // hundred milliseconds, and it only affects the order the next attempt tries them in.
    void sweepProviders()
      .then((results) => {
        if (!alive) return;
        console.log('[sources] sweep: ' + results.map((r) => r.id + '=' + (r.ok ? 'ok' : 'no')).join(', '));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  /** ⟳ on one shelf: a different list of that kind in its place, without touching the others. */
  async function shuffle(shelf: Deck) {
    const next = await shuffleShelf(shelf.id);
    if (!next) return;
    setDecks((prev) => prev.map((d) => (d.id === shelf.id ? next : d)));
  }

  useEffect(() => {
    if (!webPage) return;
    // Android back closes the in-app player instead of leaving the screen.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setWantPlay(false);
      player.pause();
      setPlaylist(null);
      setWebPage(null);
      return true;
    });
    return () => sub.remove();
  }, [webPage, player]);

  function toggleAutoplay(on: boolean) {
    setAutoplay(on);
    void saveVideoPrefs({ autoplay: on });
  }

  // ---------- source watchdog ----------
  // These sites rotate servers on their own, but a chosen server can sit on a spinner forever. Ask
  // the page whether a <video> is actually running, and fall through to the next source otherwise.

  function probePlayer(): Promise<PlayerProbe | null> {
    const ref = playerWebRef.current;
    if (!ref) return Promise.resolve(null);
    const id = 'p' + ++probeSeq.current;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        probeWaiters.current.delete(id);
        resolve(null);
      }, 2500);
      probeWaiters.current.set(id, (state) => {
        clearTimeout(timer);
        resolve(state);
      });
      ref.injectJavaScript(
        `(function(){var id=${JSON.stringify(id)};` +
          `var send=function(o){try{window.ReactNativeWebView.postMessage(JSON.stringify(o));}catch(e){}};` +
          `try{send({__probe:id,data:(${PLAYER_PROBE_JS})()});}catch(e){send({__probe:id,data:null});}})();true;`,
      );
    });
  }

  function onPlayerMessage(event: WebViewMessageEvent) {
    let msg: { __probe?: string; data?: PlayerProbe | null } | null = null;
    try {
      msg = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    const id = msg?.__probe;
    if (!id) return;
    const settle = probeWaiters.current.get(id);
    if (!settle) return;
    probeWaiters.current.delete(id);
    settle(msg?.data ?? null);
  }

  function playNextSource(): boolean {
    if (!playlist || playlist.index + 1 >= playlist.tracks.length) return false;
    void play(playlist.tracks, playlist.index + 1);
    return true;
  }

  useEffect(() => {
    if (!webPage) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let startedAt = Date.now();
    let sawFrame = false;
    let settled = false;
    let verifying = false;
    // webState is set to 'loading' by whoever opens the page; setting it here as well would be a
    // state update during the effect's own render pass.

    const check = async () => {
      if (cancelled || settled) return;
      const state = await probePlayer();
      if (cancelled || settled) return;
      if (state) {
        // A captcha is not a stalled source: pause the budget, prompt the person, and keep watching
        // for the token so playback continues by itself once the check is ticked.
        if (state.needsVerify) {
          if (!verifying) {
            verifying = true;
            setWebState('verify');
          }
          startedAt = Date.now();
          timer = setTimeout(() => void check(), 900);
          return;
        }
        if (verifying) {
          verifying = false;
          startedAt = Date.now();
          setWebState('loading');
        }
        // A running <video> is proof the source works; data buffered (readyState >= 2) is enough
        // even when autoplay was blocked.
        if (state.playing || (state.video && state.ready >= 2)) {
          settled = true;
          setWebState('playing');
          return;
        }
        if (state.frames > 0) sawFrame = true;
        if (/not available|no sources|unavailable|try another|failed to load|404/.test(state.text)) {
          settled = true;
          if (!playNextSource()) setWebState('stalled');
          return;
        }
      }
      const budget = sawFrame ? EMBED_GRACE_MS : SOURCE_LOAD_TIMEOUT_MS;
      if (Date.now() - startedAt > budget) {
        settled = true;
        // Try the next extracted source (a different provider page) before giving up.
        if (!playNextSource()) setWebState('stalled');
        return;
      }
      timer = setTimeout(() => void check(), 900);
    };

    timer = setTimeout(() => void check(), 1200);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // Re-arm for every new source; playNextSource changes `playlist`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webPage, playlist]);

  // When an episode ends, start the next one. This runs as a native listener, so it also works in
  // fullscreen on Android, where the rest of the JavaScript is paused; replace() is used there because
  // it starts loading without waiting on a promise.
  useEventListener(player, 'playToEnd', () => {
    if (!autoplay || !playlist || playlist.index + 1 >= playlist.tracks.length) return;
    const index = playlist.index + 1;
    const next = playlist.tracks[index];
    setPlaylist({ tracks: playlist.tracks, index });
    // The next row may be an embed page rather than a media file; that has to go through play().
    if (next.needsStream || !isDirectMediaUrl(next.uri)) {
      void play(playlist.tracks, index);
      return;
    }
    setWantPlay(true);
    if (Platform.OS === 'android') {
      player.replace(next.uri, true);
      player.play();
    } else {
      player.replaceAsync(next.uri).then(() => player.play(), () => setPlaylist(null));
    }
  });

  const [dl, setDl] = useState<Record<string, DownloadState>>(downloadStates());
  const [saved, setSaved] = useState<SavedVideo[]>([]);
  

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      if (!alive) return;
      setDl(downloadStates());
      loadSaved().then((s) => alive && setSaved(s.slice()));
    };
    refresh();
    const off = subscribeDownloads(refresh);
    return () => {
      alive = false;
      off();
    };
  }, []);

  const savedByKey = useMemo(() => new Map(saved.map((s) => [s.key, s])), [saved]);

  // Results grouped by the site that listed them: the same title from two sites does not play equally
  // well, so which one a row came from is worth seeing. Archive results carry no source and stay flat.
  const resultRows = useMemo((): ResultRow[] => {
    const groups = new Map<string, VideoResult[]>();
    for (const r of results) {
      const key = r.source || '';
      const list = groups.get(key);
      if (list) list.push(r);
      else groups.set(key, [r]);
    }
    const out: ResultRow[] = [];
    for (const [name, list] of groups) {
      if (name) out.push({ type: 'site', name, count: list.length });
      for (const r of list) out.push({ type: 'result', r });
    }
    return out;
  }, [results]);

  function runSearch(q: string, nextPage = 1, src: VideoSource = source, wantOverride: Want = want) {
    setLoading(true);
    setError('');
    if (nextPage === 1) setResults([]);
    return fetchResults(++searchId.current, q, nextPage, src, wantOverride);
  }

  async function fetchResults(id: number, q: string, nextPage: number, source: VideoSource, wantHere: Want = want) {
    try {
      // One search covers films and shows: each result carries its own `kind` for the label.
      let r = await searchVideos(
        q,
        'movies',
        nextPage,
        mode,
        source,
        nextPage === 1
          ? (partial) => {
              if (id === searchId.current) setResults(partial);
            }
          : undefined,
        wantHere,
      );
      if (id !== searchId.current) return;
      setResults((prev) => (nextPage === 1 ? r.results : prev.concat(r.results.filter((x) => !prev.some((p) => p.id === x.id)))));
      setTotal(r.total);
      setPage(nextPage);
      setMode(r.mode);
      if (nextPage === 1 && r.results.length === 0) setError('Nothing found. Try fewer or different words.\n\n' + r.info);
    } catch (e) {
      if (id !== searchId.current) return;
      console.log('[videos] search failed', e);
      setError(e instanceof Error && e.name !== 'AbortError' ? e.message : 'Could not reach the server.');
    } finally {
      if (id === searchId.current) setLoading(false);
    }
  }

  // Nothing is fetched until the person asks for something: opening this screen used to pull the
  // Internet Archive's most-watched list on every launch, which is a large request nobody requested.
  // Archive is searched when its source chip is chosen or a query is submitted, and not before.

  function selectTab(next: Tab) {
    if (next === tab) return;
    setTab(next);
    if (next === 'search') void runSearch(query);
  }


  function selectSource(next: VideoSource) {
    setSource(next);
    if (tab !== 'search') return;
    // Live is browsed, not looked up, so picking it with an empty box lists channels; every other source
    // stays a decision, and an empty box clears the list rather than pulling a catalogue nobody asked for.
    if (next === 'live') {
      setResults([]);
      setTotal(0);
      setError('');
      void runSearch(query, 1, next);
      return;
    }
    if (query.trim()) void runSearch(query, 1, next);
    else {
      setResults([]);
      setTotal(0);
      setError('');
    }
  }

  async function openItem(id: string) {
    setItem(null);
    setItemError('');
    setDescOpen(false);
    setItemLoading(true);
    try {
      const it = await loadVideoItem(id, source);
      if (it.episodes.length === 0) throw new Error('This item has no video that can play on a phone.');
      setItem(it);
    } catch (e) {
      setItemError(e instanceof Error ? e.message : String(e));
    } finally {
      setItemLoading(false);
    }
  }


  function closeItem() {
    setItem(null);
    setItemError('');
    setItemLoading(false);
  }

  async function play(tracks: Track[], index: number) {
    const track = tracks[index];
    const token = ++playToken.current;
    setPlaylist({ tracks, index });
    // Frontside rows are player pages, not media files. Read the real stream out of the page in the
    // hidden browser — the person only sees it if the site asks for a human check — and play that
    // in the app's own player.
    if (track.needsStream && !savedByKey.has(track.key)) {
      setWantPlay(false);
      player.pause();
      setWebPage(null);
      setWebState('loading');
      setResolving(track.title);
      console.log('[play] ' + (track.title || track.uri));
      let stream: ResolvedStream | null = null;
      try {
        stream = await resolveStream(track.uri);
      } catch {
        stream = null;
      }
      // Closing the player while the stream was being resolved cancels this attempt.
      if (token !== playToken.current) {
        console.log('[play] playback was cancelled while resolving');
        return;
      }
      setResolving('');
      if (!stream) {
        Alert.alert(
          'Could not start this one',
          'No provider answered for this episode. Try another episode, or another title.',
          [{ text: 'OK', onPress: () => stopPlaying() }],
        );
        return;
      }
      lastStream.current = stream.url;
      lastProvider.current = stream.providerId || '';
      setWantPlay(true);
      try {
        // `contentType` matters for HLS: the vixsrc playlists have no .m3u8 extension, and without saying
        // so the platform treats them as unknown and exposes no audio or subtitle tracks at all.
        await player.replaceAsync({
          uri: stream.url,
          headers: stream.headers,
          contentType: isPlaylist(stream.url) ? 'hls' : undefined,
        });
        if (token !== playToken.current) return;
        player.play();
        return;
      } catch (e) {
        console.log('[play] the player refused the stream: ' + (e instanceof Error ? e.message : String(e)));
        setWantPlay(false);
        stopPlaying();
        return;
      }
    }
    // The frontsides hand back embed and provider *pages*, not media files. expo-video would fail on
    // those, so they go to the in-app browser, which can actually play them.
    if (!isDirectMediaUrl(track.uri)) {
      setWantPlay(false);
      player.pause();
      setWebState('loading');
      setWebPage(track.uri);
      return;
    }
    setWebPage(null);
    setWantPlay(true);
    try {
      await player.replaceAsync(track.uri);
      player.play();
    } catch (e) {
      setPlaylist(null);
      Alert.alert('Could not play this video', e instanceof Error ? e.message : String(e));
    }
  }

  function playEpisode(ep: Episode) {
    if (!item) return;
    // Downloaded episodes play from the phone, the rest stream.
    const tracks = item.episodes.map((e) => {
      const local = savedByKey.get(e.key);
      return {
        key: e.key,
        title: [epLabel(e.season, e.episode), e.title].filter(Boolean).join(' · '),
        uri: local ? savedUri(local) : e.url,
        needsStream: !local && e.needsStream,
        show: item.title,
        season: e.season,
        episode: e.episode,
      };
    });
    void play(tracks, Math.max(0, tracks.findIndex((t) => t.key === ep.key)));
  }

  function playSaved(v: SavedVideo) {
    // The other downloaded episodes of the same show, in episode order.
    const same = saved
      .filter((x) => x.itemId === v.itemId)
      .sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || a.added - b.added);
    const tracks = same.map((x) => ({
      key: x.key,
      title: [epLabel(x.season, x.episode), x.title || x.itemTitle].filter(Boolean).join(' · '),
      uri: savedUri(x),
    }));
    void play(tracks, Math.max(0, tracks.findIndex((t) => t.key === v.key)));
  }

  function stopPlaying() {
    playToken.current++;
    reread.current.clear();
    setWantPlay(false);
    player.pause();
    setPlaylist(null);
    setWebPage(null);
    setResolving('');
    setWebState('loading');
  }

  function confirmDownload(eps: Episode[], label: string) {
    if (!item) return;
    // Only real media files can be downloaded; the rest are player pages.
    const downloadable = eps.filter((e) => isDirectMediaUrl(e.url));
    if (downloadable.length === 0) {
      Alert.alert('Nothing to download', 'These results are player pages, not video files. Tap a row to play it instead.');
      return;
    }
    const todo = downloadable.filter((e) => !savedByKey.has(e.key));
    if (todo.length === 0) return;
    const bytes = todo.reduce((n, e) => n + (e.size ?? 0), 0);
    if (todo.length === 1) {
      queueDownloads(todo, item.title);
      return;
    }
    Alert.alert(
      label,
      todo.length + ' videos' + (bytes ? ', about ' + formatSize(bytes) : '') + '. They download one after another and keep going if you leave this screen.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Download', onPress: () => queueDownloads(todo, item.title) },
      ]
    );
  }

  function confirmDelete(v: SavedVideo) {
    Alert.alert('Delete this video?', [epLabel(v.season, v.episode), v.title || v.itemTitle].filter(Boolean).join(' · '), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          if (nowPlaying?.key === v.key) stopPlaying();
          else if (playlist) {
            // Drop it from the episodes still to come.
            const tracks = playlist.tracks.filter((t) => t.key !== v.key);
            const index = tracks.findIndex((t) => t.key === nowPlaying?.key);
            setPlaylist(index >= 0 ? { tracks, index } : null);
          }
          void deleteSaved(v.key);
        },
      },
    ]);
  }

  // ---------- small pieces ----------

  function smallButton(label: string, onPress: () => void, primary = false) {
    return (
      <Pressable
        onPress={onPress}
        hitSlop={6}
        style={[
          styles.smallBtn,
          // The accent is the only warmth on the stage, and it is reserved for the action that matters.
          primary
            ? { backgroundColor: vt.accent }
            : { backgroundColor: vt.surface, borderColor: vt.hairline, borderWidth: 1 },
        ]}
      >
        <Text style={{ color: primary ? vt.accentInk : vt.text, fontWeight: '700', fontSize: 13 }}>{label}</Text>
      </Pressable>
    );
  }

  // A catalogue episode has no file URL until a provider answers for it, so its Download button resolves
  // first and then hands the file to the queue. A playlist is not a file, so the resolver is asked for
  // something saveable; when nobody offers one the person is told rather than given a broken download.
  const [preparing, setPreparing] = useState<string | null>(null);
  async function downloadEpisode(ep: Episode) {
    if (isDirectMediaUrl(ep.url) && !ep.needsStream) {
      confirmDownload([ep], 'Download');
      return;
    }
    if (!ep.needsStream) {
      Alert.alert('Nothing to download', 'These results are player pages, not video files. Tap a row to play it instead.');
      return;
    }
    setPreparing(ep.key);
    try {
      const stream = await resolveDownloadStream(ep.url);
      if (!stream) {
        Alert.alert(
          'No downloadable file',
          'This episode is only offered as a streaming playlist, which cannot be saved as one file. It plays fine — download is not available for it.',
        );
        return;
      }
      confirmDownload(
        [
          {
            ...ep,
            url: stream.url,
            headers: stream.headers,
            seconds: ep.seconds ?? null,
            size: ep.size ?? null,
          },
        ],
        'Download',
      );
    } catch {
      Alert.alert('Could not prepare the download', 'No provider answered for this episode. Try again in a moment.');
    } finally {
      setPreparing(null);
    }
  }

  function downloadControl(ep: Episode) {
    // A player page is HTML, not a file — but a catalogue episode can still be downloaded, because a
    // provider will hand over the file the player would have streamed. So the button is real for those.
    if (!isDirectMediaUrl(ep.url) && !ep.needsStream) {
      return smallButton('▶ Play', () => playEpisode(ep), !(nowPlaying?.key === ep.key));
    }
    if (savedByKey.has(ep.key)) return <Text style={{ color: vt.muted, fontSize: 13, fontWeight: '700' }}>Saved</Text>;
    const st = dl[ep.key];
    if (st && st.error) return smallButton('Retry', () => void downloadEpisode(ep));
    if (st && st.pct < 100) {
      return (
        <Pressable onPress={() => void cancelDownload(ep.key)} hitSlop={6}>
          <Text style={{ color: vt.muted, fontSize: 13, fontWeight: '700' }}>{st.queued ? 'Queued ✕' : st.pct + '% ✕'}</Text>
        </Pressable>
      );
    }
    if (preparing === ep.key) {
      return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <ActivityIndicator size="small" color={vt.muted} />
          <Text style={{ color: vt.muted, fontSize: 13 }}>Preparing…</Text>
        </View>
      );
    }
    return smallButton('Download', () => void downloadEpisode(ep));
  }

  // ---------- player ----------

  const playerBlock = nowPlaying && !webPage && !resolving && (
    <View style={{ backgroundColor: '#000' }}>
      <VideoView player={player} style={styles.video} fullscreenOptions={{ enable: true }} contentFit="contain" />
      <View style={[styles.nowRow, { backgroundColor: vt.surface }]}>
        <Text numberOfLines={1} style={{ flex: 1, color: vt.text, fontWeight: '600' }}>
          {nowPlaying.title}
        </Text>
        <Pressable onPress={stopPlaying} hitSlop={10}>
          <Text style={{ color: vt.text, fontWeight: '700', fontSize: 16 }}>Close</Text>
        </Pressable>
      </View>
      {playlist && playlist.tracks.length > 1 && (
        <View style={[styles.nowRow, { backgroundColor: vt.surface, paddingTop: 0 }]}>
          <Text numberOfLines={1} style={{ flex: 1, color: vt.muted, fontSize: 13 }}>
            {hasNext ? 'Next: ' + playlist.tracks[playlist.index + 1].title : 'Last episode'}
          </Text>
          <Text style={{ color: vt.text, fontSize: 13, fontWeight: '600' }}>Autoplay next</Text>
          <Switch value={autoplay} onValueChange={toggleAutoplay} />
        </View>
      )}
    </View>
  );

  // Shown in the player's place while a site's player page is being read for its stream.
  const resolvingBlock = !!resolving && (
    <View style={[styles.resolvingRow, { backgroundColor: vt.surface, borderColor: vt.hairline }]}>
      <ActivityIndicator color={vt.muted} size="small" />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ color: vt.text, fontWeight: '600' }}>
          {resolving}
        </Text>
        <Text style={{ color: vt.muted, fontSize: 13 }}>Finding the stream…</Text>
      </View>
      <Pressable onPress={stopPlaying} hitSlop={10}>
        <Text style={{ color: vt.text, fontWeight: '700' }}>Stop</Text>
      </Pressable>
    </View>
  );

  // ---------- item (film or show) ----------

  const rows: Row[] = useMemo(() => {
    if (!item) return [];
    if (item.episodes.length < 2) return item.episodes.map((ep) => ({ type: 'ep' as const, ep }));
    const bySeason = new Map<number | null, Episode[]>();
    for (const ep of item.episodes) {
      const list = bySeason.get(ep.season) || [];
      list.push(ep);
      bySeason.set(ep.season, list);
    }
    const out: Row[] = [];
    const multiSeason = bySeason.size > 1;
    for (const [season, eps] of bySeason) {
      if (multiSeason) out.push({ type: 'season', season, eps });
      for (const ep of eps) out.push({ type: 'ep', ep });
    }
    return out;
  }, [item]);

  // The deck: posters with the title *on* the artwork, a score pill and the kind, which is what makes a
  // shelf read as streaming rather than as a list of links. The fade is eight stacked bands: there is no
  // gradient library installed, and at these opacities the step is invisible.
  function deckCard(entry: DeckItem) {
    const meta = [entry.year, entry.kind === 'movie' ? 'Film' : entry.kind === 'show' ? 'Show' : ''].filter(Boolean).join(' · ');
    return (
      <Pressable key={entry.id} onPress={() => void openItem(entry.id)} style={{ width: '48%', marginBottom: 18 }}>
        <View style={[styles.deckArt, { backgroundColor: vt.surface, borderColor: vt.hairline }]}>
          {entry.poster ? (
            <Image source={{ uri: entry.poster }} style={{ width: '100%', height: '100%' }} />
          ) : (
            <Text style={{ color: vt.muted, fontWeight: '800', fontSize: 26 }}>
              {entry.title.slice(0, 2).toUpperCase()}
            </Text>
          )}
          {/* The lower half darkens so the title stays legible over any artwork. */}
          <View pointerEvents="none" style={styles.deckFade}>
            {Array.from({ length: 8 }).map((_, i) => (
              <View key={i} style={{ flex: 1, backgroundColor: 'rgba(8,9,12,' + (0.055 * (i + 1)).toFixed(3) + ')' }} />
            ))}
          </View>
          {!!entry.rating && (
            <View style={[styles.deckBadge, { backgroundColor: vt.scrim }]}>
              <Text style={{ color: vt.text, fontSize: 11, fontWeight: '800' }}>★ {entry.rating}</Text>
            </View>
          )}
          <View style={styles.deckTitleBox} pointerEvents="none">
            <Text numberOfLines={2} style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 14, lineHeight: 18 }}>
              {entry.title}
            </Text>
            {!!meta && <Text style={{ color: '#D8DCE6', fontSize: 11, marginTop: 2 }}>{meta}</Text>}
          </View>
        </View>
      </Pressable>
    );
  }

  function deckBlock() {
    if (deckLoading) {
      return (
        <View style={{ paddingHorizontal: 18 }}>
          <View style={[styles.deckArt, { backgroundColor: vt.surface, height: 16, width: 140 }]} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 14 }}>
            {Array.from({ length: 6 }).map((_, i) => (
              <View key={i} style={[styles.deckArt, { backgroundColor: vt.surface, width: '48%', marginBottom: 16 }]} />
            ))}
          </View>
        </View>
      );
    }
    if (decks.length === 0) {
      return (
        <Text style={{ color: vt.muted, textAlign: 'center', padding: 32 }}>
          Couldn&apos;t load anything right now — pull down to try again.
        </Text>
      );
    }
    // Two shelves, one per kind: twenty shows, then twenty films. Each carries its own ⟳ so one can be
    // changed without disturbing the other.
    return (
      <View>
        {decks.map((shelf) => (
          <View key={shelf.id} style={{ paddingHorizontal: 18, marginBottom: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <Text style={[styles.label, { color: vt.muted, flex: 1, paddingHorizontal: 0 }]} numberOfLines={1}>
                {(shelf.label + ' · ' + shelf.source).toUpperCase()}
              </Text>
              <Pressable
                onPress={() => void shuffle(shelf)}
                hitSlop={10}
                accessibilityLabel="Show another list"
              >
                <Text style={{ color: vt.muted, fontSize: 20 }}>⟳</Text>
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
              {shelf.items.map(deckCard)}
            </View>
            {shelf.stale ? (
              <Text style={{ color: vt.muted, fontSize: 12, textAlign: 'center', marginBottom: 8 }}>
                Showing an older list.
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    );
  }

  function itemHeader(it: VideoItem) {
    const direct = it.episodes.filter((e) => isDirectMediaUrl(e.url));
    const allBytes = direct.reduce((n, e) => n + (e.size ?? 0), 0);
    const single = it.episodes.length === 1 ? it.episodes[0] : null;
    // Other sites that listed this same title: the first working source is where it opens, and this is
    // how the person cycles to another one when that source will not play.
    const others = results.filter(
      (r) => r.id !== it.id && r.title.trim().toLowerCase() === it.title.trim().toLowerCase(),
    );
    return (
      <View style={{ paddingHorizontal: 18, paddingTop: 14 }}>
        <View style={{ flexDirection: 'row', gap: 14 }}>
          {!!it.thumb && (
            <Image
              source={{ uri: it.thumb }}
              style={{ width: 84, height: 126, borderRadius: 8, backgroundColor: vt.surface }}
              resizeMode="cover"
            />
          )}
          <View style={{ flex: 1 }}>
            <Text style={[styles.itemTitle, { color: vt.text }]}>{it.title}</Text>
            <Text style={{ color: vt.muted, marginTop: 4 }}>
              {[it.year, it.publicDomain ? 'Public domain' : '', single ? formatDuration(single.seconds) : it.episodes.length + ' videos']
                .filter(Boolean)
                .join(' · ')}
            </Text>
            {!!it.description && (
              <Pressable onPress={() => setDescOpen((o) => !o)}>
                <Text numberOfLines={descOpen ? undefined : 4} style={{ color: vt.text, marginTop: 10, lineHeight: 20 }}>
                  {it.description}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 14, marginBottom: 6, flexWrap: 'wrap' }}>
          {single ? (
            <>
              {smallButton('Play', () => playEpisode(single), true)}
              {isDirectMediaUrl(single.url) ? downloadControl(single) : null}
              {!!single.size && <Text style={{ color: vt.muted, alignSelf: 'center' }}>{formatSize(single.size)}</Text>}
            </>
          ) : direct.length > 0 ? (
            smallButton('Download all' + (allBytes ? ' (' + formatSize(allBytes) + ')' : ''), () => confirmDownload(direct, 'Download all'))
          ) : null}
        </View>
        {others.length > 0 && (
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
            <Text style={{ color: vt.muted, fontSize: 13 }}>Also on</Text>
            {others.map((r) => (
              <Pressable
                key={r.id}
                onPress={() => {
                  closeItem();
                  void openItem(r.id);
                }}
                style={[styles.chip, { backgroundColor: vt.surface, borderColor: vt.hairline }]}
              >
                <Text style={{ color: vt.text, fontWeight: '700', fontSize: 13 }}>{r.source || 'source'}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
    );
  }

  function renderRow({ item: row }: { item: Row }) {
    if (row.type === 'season') {
      const bytes = row.eps.reduce((n, e) => n + (e.size ?? 0), 0);
      const label = row.season == null ? 'Other videos' : 'Season ' + row.season;
      return (
        <View style={[styles.seasonRow, { borderColor: vt.hairline }]}>
          <Text style={{ color: vt.text, fontWeight: '700', fontSize: 16, flex: 1 }}>{label}</Text>
          {row.eps.some((e) => isDirectMediaUrl(e.url))
            ? smallButton('Download season' + (bytes ? ' (' + formatSize(bytes) + ')' : ''), () => confirmDownload(row.eps, 'Download ' + label))
            : null}
        </View>
      );
    }
    const ep = row.ep;
    const playing = nowPlaying?.key === ep.key;
    // The row is a card: a 16:9 still, the season/episode in the accent, then date · runtime · score, then
    // two lines of synopsis when there is one. A missing still falls back to the show's poster, so the list
    // never shows a grey hole.
    const still = ep.still || item?.thumb || '';
    const meta = [shortDate(ep.airDate), formatDuration(ep.seconds), formatSize(ep.size)].filter(Boolean).join(' · ');
    return (
      <Pressable
        onPress={() => playEpisode(ep)}
        style={[styles.epCard, { backgroundColor: vt.surface, borderColor: vt.hairline }]}
      >
        <View style={[styles.epStill, { backgroundColor: vt.surfaceAlt }]}>
          {still ? (
            <Image source={{ uri: still }} style={{ width: '100%', height: '100%' }} />
          ) : (
            <Text style={{ color: vt.muted, fontSize: 18 }}>▶</Text>
          )}
        </View>
        <View style={{ flex: 1, paddingRight: 8 }}>
          <Text numberOfLines={2} style={{ color: vt.text, fontWeight: playing ? '800' : '600', fontSize: 15 }}>
            {(playing ? '▶ ' : '') + [epLabel(ep.season, ep.episode), ep.title].filter(Boolean).join(' · ')}
          </Text>
          {!!meta && (
            <Text numberOfLines={1} style={{ color: vt.muted, fontSize: 12, marginTop: 3 }}>
              {meta}
            </Text>
          )}
          {!!ep.overview && (
            <Text numberOfLines={2} style={{ color: vt.dim, fontSize: 13, marginTop: 4, lineHeight: 17 }}>
              {ep.overview}
            </Text>
          )}
        </View>
        {downloadControl(ep)}
      </Pressable>
    );
  }

  // ---------- saved ----------

  function renderSaved({ item: v }: { item: SavedVideo }) {
    const playing = nowPlaying?.key === v.key;
    return (
      <Pressable onPress={() => playSaved(v)} style={[styles.epRow, { borderColor: vt.hairline }]}>
        <View style={{ flex: 1, paddingRight: 10 }}>
          <Text numberOfLines={2} style={{ color: vt.text, fontWeight: playing ? '800' : '600', fontSize: 15 }}>
            {(playing ? '▶ ' : '') + [epLabel(v.season, v.episode), v.title].filter(Boolean).join(' · ')}
          </Text>
          <Text numberOfLines={1} style={{ color: vt.muted, fontSize: 13, marginTop: 2 }}>
            {[v.itemTitle !== v.title ? v.itemTitle : '', formatSize(v.size)].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {smallButton('Delete', () => confirmDelete(v))}
      </Pressable>
    );
  }

  const activeDownloads = Object.entries(dl).filter(([, s]) => !s.error && s.pct < 100).length;

  // ---------- layout ----------

  const showingItem = item || itemLoading || itemError;

  return (
    <View style={{ flex: 1, backgroundColor: vt.bg, paddingTop: insets.top }}>
      <View style={styles.header}>
        {/* Home is in the same corner on every page. Inside an item that corner becomes the way back to
            the results, which is what a person expects there. */}
        {showingItem ? (
          <Pressable onPress={() => closeItem()} hitSlop={12}>
            <Text style={{ color: vt.text, fontSize: 16, fontWeight: '600' }}>‹ Results</Text>
          </Pressable>
        ) : (
          <HomeButton color={vt.text} />
        )}
        <Text style={{ color: vt.text, fontSize: 18, fontWeight: '700' }}>Movies & TV</Text>
        <View style={{ width: 60 }} />
      </View>

      {playerBlock}
      {resolvingBlock}

      {showingItem ? (
        itemLoading ? (
          <View style={styles.center}>
            <ActivityIndicator color={vt.muted} />
          </View>
        ) : itemError ? (
          <View style={styles.center}>
            <Text style={{ color: vt.muted, textAlign: 'center' }}>{itemError}</Text>
          </View>
        ) : (
          <FlatList
            data={rows}
            keyExtractor={(r, i) => (r.type === 'ep' ? r.ep.key : 'season-' + r.season + '-' + i)}
            renderItem={renderRow}
            ListHeaderComponent={item ? itemHeader(item) : undefined}
            extraData={[dl, saved, nowPlaying, descOpen, vt]}
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          />
        )
      ) : (
        <>
          <View style={{ paddingHorizontal: 18 }}>
            {tab !== 'saved' ? (
              // One search bar with the directory inside it: the field is the whole width and the
              // trailing segment names where the search will look.
              <View
                style={[
                  styles.searchBar,
                  { backgroundColor: vt.surface, borderColor: vt.hairline },
                ]}
              >
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  onSubmitEditing={() => void runSearch(query)}
                  placeholder={PLACEHOLDERS[source] ?? 'Search movies & shows'}
                  placeholderTextColor={vt.muted}
                  returnKeyType="search"
                  autoCorrect={false}
                  style={[styles.searchInput, { color: vt.text }]}
                />
                <Pressable onPress={() => setPickerOpen(true)} hitSlop={8} style={styles.searchDir}>
                  <Text numberOfLines={1} style={{ color: vt.text, fontWeight: '700', fontSize: 13 }}>
                    {DIRECTORY_LABEL[source] ?? 'TMDB'} ▾
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {/* One quiet link, not a row of chips: the downloads. */}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 10 }}>
              <Pressable onPress={() => selectTab(tab === 'saved' ? 'search' : 'saved')} hitSlop={8}>
                <Text style={{ color: vt.muted, fontSize: 13 }}>
                  {tab === 'saved' ? '‹ Back to search' : 'Downloads' + (saved.length ? ' (' + saved.length + ')' : '')}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* The directory sheet: one choice, then it closes. */}
          <Modal visible={pickerOpen} transparent animationType="fade" onRequestClose={() => setPickerOpen(false)}>
            <Pressable style={styles.sheetBackdrop} onPress={() => setPickerOpen(false)}>
              <Pressable
                style={[styles.sheet, { backgroundColor: vt.bg, borderColor: vt.hairline }]}
                onPress={() => {}}
              >
                <Text style={[styles.label, { color: vt.muted }]}>SEARCH IN</Text>
                {DIRECTORIES.map((entry) => {
                  const active = source === entry.key;
                  return (
                    <Pressable
                      key={entry.key}
                      onPress={() => {
                        setPickerOpen(false);
                        selectSource(entry.key);
                      }}
                      style={[styles.sheetRow, { borderColor: vt.hairline }]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: vt.text, fontWeight: active ? '800' : '600', fontSize: 15 }}>
                          {entry.label}
                        </Text>
                        <Text style={{ color: vt.muted, fontSize: 12, marginTop: 2 }}>{entry.hint}</Text>
                      </View>
                      {active ? <Text style={{ color: vt.text, fontSize: 15 }}>✓</Text> : null}
                    </Pressable>
                  );
                })}
              </Pressable>
            </Pressable>
          </Modal>

          {tab === 'saved' ? (
            <FlatList
              data={saved}
              keyExtractor={(v) => v.key}
              renderItem={renderSaved}
              extraData={[nowPlaying, vt]}
              contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
              ListEmptyComponent={
                <Text style={{ color: vt.muted, textAlign: 'center', padding: 32 }}>
                  {activeDownloads ? 'Downloading ' + activeDownloads + ' video(s)…' : 'Videos you download appear here and play without internet.'}
                </Text>
              }
            />
          ) : (
            <FlatList
              data={resultRows}
              keyExtractor={(row) => (row.type === 'site' ? 'site:' + row.name : row.r.id)}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
              onEndReachedThreshold={0.6}
              onEndReached={() => {
                if (!loading && results.length > 0 && results.length < total) void runSearch(query, page + 1);
              }}
              renderItem={({ item: row }) =>
                row.type === 'site' ? (
                  <View style={[styles.siteHeader, { borderColor: vt.hairline }]}>
                    <Text numberOfLines={1} style={{ color: vt.text, fontWeight: '700', fontSize: 13 }}>
                      {row.name}
                    </Text>
                    <Text style={{ color: vt.muted, fontSize: 12 }}>
                      {row.count === 1 ? '1 result' : row.count + ' results'}
                    </Text>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => void openItem(row.r.id)}
                    style={[styles.resultRow, { borderColor: vt.hairline }]}
                  >
                    <Image
                      source={row.r.thumb ? { uri: row.r.thumb } : undefined}
                      style={[styles.thumb, { backgroundColor: vt.surface }]}
                      resizeMode="cover"
                    />
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={2} style={{ color: vt.text, fontWeight: '600', fontSize: 15 }}>
                        {row.r.title}
                      </Text>
                      <Text numberOfLines={1} style={{ color: vt.muted, fontSize: 13, marginTop: 3 }}>
                        {[
                          row.r.kind === 'show' ? 'Show' : row.r.kind === 'movie' ? 'Film' : '',
                          row.r.year,
                          row.r.runtime,
                          row.r.publicDomain ? 'Public domain' : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    </View>
                  </Pressable>
                )
              }
              ListHeaderComponent={
                !query.trim() && results.length > 0 ? (
                  <Text style={[styles.label, { color: vt.muted }]}>MOST WATCHED</Text>
                ) : undefined
              }
              ListEmptyComponent={
                !loading ? (
                  // With nothing typed and nothing found, the deck is the content: the screen opens onto
                  // titles rather than onto instructions.
                  !query.trim() && results.length === 0 ? (
                    deckBlock()
                  ) : (
                    <Text style={{ color: vt.muted, textAlign: 'center', padding: 32 }}>
                      {query.trim()
                        ? 'Nothing found — try different words.'
                        : source === 'archive'
                          ? 'Search the Internet Archive for films and shows.'
                          : 'Search for a film or show.'}
                    </Text>
                  )
                ) : undefined
              }
              ListFooterComponent={
                loading ? (
                  <ActivityIndicator color={vt.muted} style={{ margin: 24 }} />
                ) : error ? (
                  <Text style={{ color: vt.muted, textAlign: 'center', padding: 24 }}>{error}</Text>
                ) : undefined
              }
            />
          )}
        </>
      )}

      {webPage ? (
        <View style={styles.webOverlay}>
          <View style={[styles.webHeader, { backgroundColor: vt.surface }]}>
            <Text numberOfLines={1} style={{ flex: 1, color: vt.text, fontWeight: '600' }}>
              {nowPlaying ? nowPlaying.title : 'Video'}
            </Text>
            {webState === 'loading' ? (
              <Text style={{ color: vt.muted, fontSize: 12 }}>Loading…</Text>
            ) : webState === 'verify' ? (
              <Text style={{ color: vt.text, fontSize: 12, fontWeight: '700' }}>Tick the check ✓</Text>
            ) : webState === 'stalled' ? (
              <Text style={{ color: vt.muted, fontSize: 12 }}>No source started</Text>
            ) : null}
            {hasNext ? (
              <Pressable onPress={() => playNextSource()} hitSlop={10}>
                <Text style={{ color: vt.text, fontWeight: '600', fontSize: 13 }}>Next source</Text>
              </Pressable>
            ) : null}
            <Pressable onPress={stopPlaying} hitSlop={10}>
              <Text style={{ color: vt.text, fontWeight: '700', fontSize: 16 }}>Close</Text>
            </Pressable>
          </View>
          <WebView
            ref={playerWebRef}
            source={{ uri: webPage }}
            style={styles.webFrame}
            originWhitelist={['*']}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            allowsFullscreenVideo
            mediaPlaybackRequiresUserAction={false}
            setSupportMultipleWindows={false}
            onMessage={onPlayerMessage}
            // Ad pop-ups on these players redirect to other sites, and the https ones iOS resolves as
            // universal links are what launch the Amazon app. App schemes are refused in every frame;
            // top-frame navigation must stay on the site's own host. Player iframes are untouched.
            onShouldStartLoadWithRequest={(req) => {
              if (req.url !== 'about:blank' && !/^https?:/i.test(req.url)) return false;
              if (!req.isTopFrame) return true;
              return sameSite(hostOfUrl(req.url), hostOfUrl(webPage ?? ''));
            }}
          />
        </View>
      ) : null}

    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingVertical: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  chips: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  chip: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 18, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 11, fontSize: 16, marginBottom: 6 },
  // The search bar: one rounded box, the field filling it, the directory as a trailing segment.
  searchBar: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 10, paddingLeft: 14 },
  searchInput: { flex: 1, paddingVertical: 11, fontSize: 16 },
  searchDir: { paddingHorizontal: 12, paddingVertical: 11, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: '#ffffff22' },
  sheetBackdrop: { flex: 1, backgroundColor: '#00000088', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, borderWidth: StyleSheet.hairlineWidth, paddingBottom: 28, paddingTop: 6 },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  label: { fontSize: 12, fontWeight: '700', letterSpacing: 1, marginTop: 12, marginBottom: 4, paddingHorizontal: 18 },
  resultRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  // An episode card: still + text + download control, with the hairline that makes it read as an object.
  epCard: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 18, marginBottom: 10, padding: 10, borderRadius: 16, borderWidth: 1 },
  epStill: { width: 96, height: 54, borderRadius: 10, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  thumb: { width: 88, height: 62, borderRadius: 6 },
  // A deck tile: 2:3 poster, two columns, so a 20-item deck is one screen-and-a-half of scrolling.
  deckArt: { width: '100%', aspectRatio: 2 / 3, borderRadius: 16, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  // The fade that keeps a title legible over any poster, and the box it sits in.
  deckFade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '52%' },
  deckTitleBox: { position: 'absolute', left: 10, right: 10, bottom: 10 },
  deckBadge: { position: 'absolute', top: 8, right: 8, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 8 },
  itemTitle: { fontSize: 22, fontWeight: '700' },
  seasonRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingTop: 22, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  // The site a group of results came from.
  siteHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', paddingHorizontal: 18, paddingTop: 20, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  epRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  smallBtn: { paddingVertical: 7, paddingHorizontal: 12, borderRadius: 8 },
  video: { width: '100%', aspectRatio: 16 / 9 },
  nowRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 10 },
  resolvingRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  // Full-screen in-app browser for embed / provider pages.
  webOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000' },
  webHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingTop: 8, paddingBottom: 10 },
  webFrame: { flex: 1, backgroundColor: '#000' },
});
