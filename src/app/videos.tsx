import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useEventListener } from 'expo';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { videoTheme } from '../constants/videoTheme';
import { EmbedPlayer } from '../components/EmbedPlayer';
import { HomeButton } from '../components/HomeButton';
import { PartySheet } from '../components/PartySheet';
import { VideoSettingsSheet } from '../components/VideoSettingsSheet';
import { VideoStage } from '../components/VideoStage';
import { proxyOutcome, webProxyBase } from '../services/videoSearch/webProxy';
import { usePlayer } from '../services/videoSearch/usePlayer';
import { fetchSkipSegments, type SkipSegments } from '../services/videoSearch/introSegments';
import { showIdFromUrl } from '../services/videoSearch/streamTarget';
import { avoidProvider, avoidStreamHost, forgetStream, resolveDownloadStream, resolveStream, type ResolvedStream } from '../services/videoSearch/playback';
import { isPlaylist, noteProviderMessage, sweepProviders } from '../services/videoSearch/sources';
import { MODE_LABEL, cycleShelf, deckRank, openDecks, type Deck, type DeckItem } from '../services/decks';
import { parseInvite, shareMessage } from '../services/party/sync';
import { announcePartyClosed, type PartyIntent } from '../services/party/room';
import { listSavedParties, removeParty, saveParty, touchParty, type SavedParty } from '../services/party/registry';
import { partyChipLabel, useParty } from '../services/party/useParty';
import {
  continueWatching,
  flushProgress,
  noteProgress,
  progressShare,
  remainingLabel,
  type WatchEntry,
} from '../services/watchProgress';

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

type Tab = 'home' | 'search' | 'saved';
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
  // What the row already knew about its length, so a resume card has a denominator before the stream does.
  duration?: number | null;
  /** For a stream that insists on it (a live channel's User-Agent/Referer), applied to the media request. */
  headers?: Record<string, string>;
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
  { key: 'tmdb', label: 'TMDB', hint: 'Films and shows, with posters and every episode' },
  { key: 'live', label: 'Live channels', hint: 'Free live TV, browsed rather than searched' },
  { key: 'archive', label: 'Internet Archive', hint: 'Public-domain films, old television and community uploads' },
  { key: 'commons', label: 'Wikimedia Commons', hint: 'Freely licensed video' },
];

const DIRECTORY_LABEL: Record<string, string> = {
  tmdb: 'TMDB',
  live: 'Live',
  archive: 'Archive',
  commons: 'Commons',
};

const PLACEHOLDERS: Record<string, string> = {
  tmdb: 'Search movies & shows',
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

// A rail card: five fit across a phone and the fifth is clipped by the edge, which is what makes a rail read
// as swipable without an arrow or a hint.
const RAIL_CARD_WIDTH = 132;

/** How long the credits run before the next episode starts by itself, unless the ✕ is pressed. */
const NEXT_EPISODE_COUNTDOWN_SEC = 5;
/**
 * Without credits data there is no window to hook, so the last minute of the file stands in for one.
 *
 * The box appears there and waits — it is never clicked for anyone. One minute is enough to notice it and
 * not so long that it sits over the picture for a tenth of a short episode.
 */
const NO_CREDITS_NEXT_SEC = 60;

function epLabel(season: number | null, episode: number | null): string {
  if (season != null && episode != null) return 'S' + season + ' E' + episode;
  if (episode != null) return 'E' + episode;
  return '';
}

/**
 * A season's name, used by both the section heading and the filter, so the two can never disagree.
 *
 * `null` is not "season zero": it is the group an item uses for files that carry no season number — an archive film
 * split into parts, a Commons recording. "Other videos" is what that heading already said.
 */
function seasonLabel(season: number | null): string {
  return season == null ? 'Other videos' : 'Season ' + season;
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
  // A card tapped on the category screen arrives as `open=<item id>`: this screen owns the item path and
  // the player, so the second route hands the id over instead of reimplementing them.
  const routeParams = useLocalSearchParams<{
    open?: string;
    s?: string;
    e?: string;
    t?: string;
    play?: string;
    /** A room to join as well as an item to open: set by the party landing route. */
    party?: string;
    /** When the invitation was written, so the seconds it spent in a message are not lost. */
    at?: string;
    /** '1' when the sender's player was still running. */
    p?: string;
  }>();
  const openedFromRoute = useRef('');
  const joinedRoute = useRef('');
  // A party link asks for a specific episode and a specific moment; this parks both until the item arrives.
  const pendingStart = useRef<{
    season: number | null;
    episode: number | null;
    positionSec: number;
    playing: boolean;
  } | null>(null);
  const startTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A guest arriving at a paused room must not watch the film begin and stop again a second later. The link says
  // whether the sender was playing; this carries that answer as far as the moment the player is ready.
  const startPaused = useRef(false);
  // The party sheet, opened from the player's "Watch together" control.
  const [partyOpen, setPartyOpen] = useState(false);
  // Playback preferences, which used to be two switches in the player's own row.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Which season the episode list is showing: null is "all of them", which is what a show opens on.
  const [seasonFilter, setSeasonFilter] = useState<number | null>(null);
  const [seasonPickerOpen, setSeasonPickerOpen] = useState(false);
  /**
   * Why playback could not start.
   *
   * This exists because `Alert.alert` is an empty function under react-native-web: on Windows the whole
   * "no provider answered" path used to be invisible, which reads as a dead button rather than a refusal. On a phone
   * the alert still does the talking.
   */
  const [playError, setPlayError] = useState('');
  /** A party that could not be started, said inside the sheet. Never swallowed: a dead button is the worst result. */
  const [partyError, setPartyError] = useState('');

  // Intro and credits windows for what is playing, from community data (`introSegments.ts`). All optional: no data
  // means no buttons, which is the right failure for a convenience.
  //
  // Both are kept *with the episode URL they describe* rather than cleared when the episode changes. Clearing is a
  // setState inside an effect — a cascading render the React Compiler rejects — and it would also leave the flags
  // briefly describing the previous episode. Comparing the URL makes a stale answer simply not match, with no state
  // written at all.
  const [segmentsFor, setSegmentsFor] = useState<{ uri: string; data: SkipSegments | null } | null>(null);
  const [flagsFor, setFlagsFor] = useState<{ uri: string; intro: boolean; outro: boolean } | null>(null);
  /** Seconds left before the next episode starts by itself, or null when nothing is counting. */
  const [nextIn, setNextIn] = useState<number | null>(null);
  /**
   * The last-minute fallback box, stamped with the episode it belongs to.
   *
   * Separate from `nextIn` because it is not a countdown: it offers the button and nothing else, so it must
   * not be armed, cancelled or advanced by the credits logic.
   */
  const [endSoon, setEndSoon] = useState<{ uri: string; on: boolean } | null>(null);
  const [playingNow, setPlayingNow] = useState(false);



  // Everything that is actually video — the stage, the cards, the artwork — uses the Videos template,
  // because a beige field is a paper metaphor and it mutes a poster.
  const vt = videoTheme();
  const insets = useSafeAreaInsets();

  const [tab, setTab] = useState<Tab>('home');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<VideoResult[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<SearchMode>("title");
  // The catalogue is the default because it answers with no browser and no key: cards with pictures and
  // the whole season list. Frontsideo stays for the cases it cannot cover.
  const [source, setSource] = useState<VideoSource>('tmdb');
  // Both kinds are searched together and no filter is offered: a TMDB search returns films and shows, and
  // each row already says which it is.
  const want: Want = 'any';
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // The home shelves: the screen opens onto content rather than onto a menu (VIDEOS-HOME-SPEC.md).
  // Two of them, one per kind: twenty shows and twenty films.
  const [decks, setDecks] = useState<Deck[]>([]);
  // Where the person got to, per episode key: the shelf at the top and the bars on the episode rows.
  const [watched, setWatched] = useState<WatchEntry[]>([]);
  /** Parties this device has joined, for the shelf on the home page (a week of no use ends one). */
  const [savedParties, setSavedParties] = useState<SavedParty[]>([]);
  // A position to seek to once the player is ready, and an episode key to start once the item loads.
  const pendingSeek = useRef<number | null>(null);
  /** The episode that has already been advanced from, so the two end-of-file signals cannot both fire. */
  const advancedFor = useRef('');
  const pendingPlayKey = useRef('');
  const [deckLoading, setDeckLoading] = useState(true);
  // The directory sheet, opened from the trailing segment of the search bar.
  const [pickerOpen, setPickerOpen] = useState(false);
  const searchId = useRef(0);
  /** As-you-type debounce: one timer, cancelled by the next keystroke. */
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [item, setItem] = useState<VideoItem | null>(null);
  const [itemLoading, setItemLoading] = useState(false);
  const [itemError, setItemError] = useState('');
  const [descOpen, setDescOpen] = useState(false);

  // What is playing, and the episodes around it so the next one can start by itself.
  const [playlist, setPlaylist] = useState<{ tracks: Track[]; index: number } | null>(null);
  const nowPlaying = playlist ? playlist.tracks[playlist.index] : null;
  const episodeUri = nowPlaying?.uri ?? '';
  const segments = segmentsFor && segmentsFor.uri === episodeUri ? segmentsFor.data : null;
  const inIntro = !!flagsFor && flagsFor.uri === episodeUri && flagsFor.intro;
  const inOutro = !!flagsFor && flagsFor.uri === episodeUri && flagsFor.outro;
  /** The fallback: near the end, with no credits data to know better. */
  const nearEnd = !!endSoon && endSoon.uri === episodeUri && endSoon.on;
  const hasNext = !!playlist && playlist.index + 1 < playlist.tracks.length;
  // Under the video everything lives on one line, so the row sheds its least important item rather than wrapping: the
  // "Next: …" look-ahead is the only thing there that is not a control, and on a narrow phone it goes.
  const { width: viewportWidth } = useWindowDimensions();
  const cramped = viewportWidth < 440;
  /**
   * On the web the player belongs *inside* the list, not above it.
   *
   * A desktop video page scrolls the picture away and lets the episode list take the screen; here that is one change —
   * the player becomes the list's header, so the list's existing scrolling carries it out of view instead of pinning it
   * for ever. On a phone the player stays pinned above the list, where it belongs: there is no room to spare and the
   * system player is a tap away.
   */
  const playerInList = Platform.OS === 'web';
  const [autoplay, setAutoplay] = useState(true);
  // Keep playing when the app is put in the background, and start picture-in-picture on the way out. The preference
  // is ours; whether it can work is the native build's (see the expo-video plugin in app.json).
  //
  // The initial value matches `loadVideoPrefs`'s default rather than `false`, because the first frames are played
  // before the stored preference has been read: starting at `false` would make a rebuilt app look as though PiP was
  // off even when it is on, for as long as the file read takes.
  const [background, setBackground] = useState(true);
  const player = usePlayer(null);
  // Set when a new video should start as soon as it has loaded; a play() sent while it is
  // still loading can be dropped.
  const [wantPlay, setWantPlay] = useState(false);
  // A source that only exists as a browser page is shown in the embed player instead of the native one.
  const [webPage, setWebPage] = useState<string | null>(null);
  // While a frontside player page is being turned into a stream, so the wait is visible.
  const [resolving, setResolving] = useState('');
  // Whether the current web source ever started playing; drives the fallback to the next source.
  // Bumped whenever playback is started or stopped, so a slow stream lookup cannot start playing
  // after the person has already closed the player.
  const playToken = useRef(0);
  // Pages whose stream was refused once and re-read. These CDNs answer 429 to a burst (the hidden
  // browser has just fetched the same file), and a fresh capture comes back with a new signature.
  const reread = useRef(new Set<string>());
  // The last stream handed to the player, so a refusal can name the host, and the provider behind it so
  // the health layer learns which one refused.
  const lastStream = useRef('');
  // The last playback status the player reported, shared with the party so a rebuffer is not mistaken for a pause.
  const playerStatus = useRef<string>('idle');
  const lastProvider = useRef('');

  /**
   * The watch party, bound to this player.
   *
   * WATCH-PARTY-INVITES.md §12 asks for exactly this shape: an *observer*, not a rewrite. Every control below is a
   * guarded read or write on the same player playback already drives, and the loop inside the hook returns on its
   * first line when there is no room — so with no party nothing subscribes, reads or writes anything.
   *
   * `seek` and `play` are wrapped in try/catch because the player refuses both before an asset is ready, and a
   * correction that arrives during a resolve is normal rather than exceptional.
   */
  const party = useParty({
    position: () => {
      try {
        return player.currentTime || 0;
      } catch {
        return 0;
      }
    },
    playing: () => {
      try {
        return player.playing;
      } catch {
        return false;
      }
    },
    ready: () => !!nowPlaying && !resolving,
    status: () => playerStatus.current,
    currentIntent: () =>
      item && nowPlaying
        ? { itemId: item.id, season: nowPlaying.season ?? null, episode: nowPlaying.episode ?? null }
        : null,
    seek: (to) => {
      try {
        player.currentTime = to;
      } catch {
        // Not ready; the next correction will land.
      }
    },
    play: () => {
      try {
        player.play();
      } catch {
        // Same.
      }
    },
    pause: () => {
      try {
        player.pause();
      } catch {
        // Same.
      }
    },
    setRate: (rate) => {
      try {
        // A 2% speed nudge is inaudible only if the pitch is held, which is the whole reason it is invisible.
        player.preservesPitch = true;
        player.playbackRate = rate;
      } catch {
        // A player that refuses a rate is still watchable; it just cannot nudge, so it seeks instead.
      }
    },
    onIntent: (intent, seekTo, playing) => openFromParty(intent, seekTo, playing),
  });

  // Every party open on this screen is a saved party: the card is what makes leaving and coming back
  // need no code at all. Written once the room, the item and the playing track are all known.
  useEffect(() => {
    if (!party.active || !party.code || !item || !nowPlaying) return;
    const intent: PartyIntent = {
      itemId: item.id,
      season: nowPlaying.season ?? null,
      episode: nowPlaying.episode ?? null,
    };
    const subtitle =
      nowPlaying.season != null && nowPlaying.episode != null
        ? 'S' + nowPlaying.season + ' E' + nowPlaying.episode
        : 'Film';
    let alive = true;
    void saveParty({
      code: party.code,
      intent,
      title: item.title || nowPlaying.show || nowPlaying.title || 'Watch party',
      subtitle,
      poster: item.thumb ?? '',
    }).then((list) => alive && setSavedParties(list));
    return () => {
      alive = false;
    };
  }, [party.active, party.code, item, nowPlaying]);

  // Leaving a room — or a room that someone deleted for us — is the moment the shelf changed.
  useEffect(() => {
    if (party.active) return;
    let alive = true;
    void listSavedParties().then((list) => alive && setSavedParties(list));
    return () => {
      alive = false;
    };
  }, [party.active, party.code]);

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
    // The party needs to know when the player is mid-rebuffer: a stalled player's `playing` flag is not a statement
    // of intent (ExoPlayer reports false while filling its buffer), and publishing that as a pause would stop
    // everyone else's film because one person's connection hiccuped.
    playerStatus.current = status;
    if (status === 'error') {
      // The stream was captured, so a failure here is the CDN refusing the app's own player.
      console.log('[player] error on ' + (nowPlaying?.uri ?? 'no track') + ': ' + (error?.message || 'no message'));
    }
    if (status === 'readyToPlay') {
      settleAudioLanguage();
      // A resume position is only meaningful once the player can accept a seek.
      if (pendingSeek.current != null) {
        const at = pendingSeek.current;
        pendingSeek.current = null;
        try {
          player.currentTime = at;
        } catch {
          // Seeking before the asset is ready is not fatal; playback simply starts at the beginning.
        }
      }
      player.timeUpdateEventInterval = 1;
    }
    if (status === 'readyToPlay' && wantPlay) {
      setWantPlay(false);
      if (startPaused.current || (party.active && !party.roomPlaying)) {
        // Loaded at the right moment, and waiting: the room is paused, so this side is too (§4.2, criterion 4).
        // Without the room gate a pause arriving mid-load left `wantPlay` armed, and the stream auto-played the
        // moment it became ready — a video starting on its own right after somebody pressed pause.
        startPaused.current = false;
      } else {
        player.play();
      }
    }
    // A stream read out of a site can still be refused by its CDN: an expired signature, a hotlink
    // check, or a rate limit because the hidden browser fetched the same file moments ago. Reading it
    // again gets a new signature, so try that once before giving up on the app's own player.
    if (status === 'error' && nowPlaying?.needsStream && !webPage) {
      const uri = nowPlaying.uri;
      forgetStream(uri);
      // Name the host that refused us: re-reading the same CDN would only be throttled again, so the next attempt
      // should come from a different provider. On the web the "host" in hand is the local proxy, and recording the
      // proxy itself as a bad CDN would be nonsense — the proxy is the only way this platform reaches anything.
      const badHost = hostOfUrl(lastStream.current);
      if (badHost && Platform.OS !== 'web') avoidStreamHost(badHost);
      if (lastProvider.current) noteProviderMessage(lastProvider.current, String(error?.message ?? 'refused'));
      // Ask the other provider on the retry: a CDN answering 429 will answer it again, so re-resolving the same one is
      // the difference between one retry and no retry at all.
      if (lastProvider.current) avoidProvider(lastProvider.current);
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
      //
      // `keepParty`: one side being unable to play is exactly the case §5 says must not end the room — the other
      // person keeps watching and this one can rejoin the moment their side works again.
      console.log('[play] another source refused it too; stopping ' + uri);
      stopPlaying({ keepParty: true });
      // On the web there is no alert to carry this, and the stage has just been hidden — without this line the
      // failure is a player that silently disappears, which is exactly how "it will not load this episode" presents.
      //
      // The proxy is deliberately *not* named here any more. Resolving got this far through it, so it did its job; the
      // refusal came from further out, and blaming `localhost:8090` sent the reader to the wrong end of the chain.
      if (Platform.OS === 'web') {
        setPlayError(
          'This episode would not play in this browser' +
            (error?.message ? ': ' + error.message : '.') +
            ' Other episodes are unaffected — this one is served differently, and it plays on the phone.',
        );
      }
    }
  });

  // A captured stream can be accepted by the player and then never run, because the CDN refuses the
  // segments rather than the playlist. Say whether it actually started, not just whether it loaded.
  /**
   * Progress, recorded while it is happening.
   *
   * `timeUpdate` fires on the player's own interval, so the position is always fresh without a timer of our
   * own. The entry carries the item as well as the episode, because a continue card has to reopen the *show*
   * and then the right episode — an episode key alone cannot be turned back into an item.
   */
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    // The skip buttons are driven from here because this is the one signal that says where the playhead actually is.
    // Both setters bail out when the answer has not changed, so an ordinary second of playback costs no render.
    if (segments) {
      const intro = segments.intro;
      const insideIntro = !!intro && currentTime >= intro.start && currentTime < intro.end - 1;
      const outro = segments.outro;
      const insideOutro = !!outro && currentTime >= outro.start && currentTime < outro.end - 0.5;
      // Written only when something changed, and stamped with the episode it describes: one render per transition
      // rather than one per second.
      if (flagsFor?.uri !== episodeUri || flagsFor.intro !== insideIntro || flagsFor.outro !== insideOutro) {
        setFlagsFor({ uri: episodeUri, intro: insideIntro, outro: insideOutro });
      }
      // Armed exactly once, on the way in. Arming it every tick would undo a "Cancel" a second later; arming it only
      // here means a cancellation holds for this credit roll and the next one starts fresh.
      if (insideOutro && !inOutro) {
        setNextIn(autoplay && hasNext ? NEXT_EPISODE_COUNTDOWN_SEC : null);
      }
    }
    // Where the end is: the track's own duration, or whatever the player reports for this stream.
    const total = nowPlaying?.duration ?? player.duration ?? 0;
    const remaining = total > 0 ? total - currentTime : Infinity;

    // No credits window to hook means the last minute stands in for one: the box appears there and waits to
    // be pressed. With credits data the countdown above owns this decision and nothing here runs.
    if (hasNext) {
      const soon = !segments?.outro && remaining <= NO_CREDITS_NEXT_SEC && remaining > 0.5;
      if (endSoon?.uri !== episodeUri || endSoon.on !== soon) setEndSoon({ uri: episodeUri, on: soon });
    } else if (endSoon) {
      setEndSoon(null);
    }

    // An end that never arrives as an event. Some streams stop a fraction of a second before the duration and
    // never raise `playToEnd`; the platform's own event is not available on every loader, and the position is
    // the one signal all three platforms share. `advanceEpisode()` refuses a second call for this episode, so
    // this can run alongside the event listener.
    if (autoplay && hasNext && total > 0 && currentTime >= total - 0.4) advanceEpisode();

    const track = nowPlaying;
    // Without an item there is nothing to reopen later, so a position recorded here could never be resumed.
    if (!track || currentTime < 5 || !item?.id) return;
    const seconds = track.duration ?? player.duration ?? 0;
    noteProgress(
      {
        key: track.key,
        itemId: item.id,
        title: track.show || item.title || track.title,
        subtitle:
          track.season != null && track.episode != null
            ? epLabel(track.season, track.episode) + (track.title ? ' · ' + track.title.split(' · ').pop() : '')
            : 'Film',
        poster: item.thumb ?? '',
        season: track.season ?? null,
        episode: track.episode ?? null,
        positionSec: Math.round(currentTime),
        durationSec: Math.round(seconds),
      },
      // What follows this episode, so finishing it can hand the card over instead of dropping it. The list is
      // already in hand here; asking for it again later would mean a request just to fill a card.
      (() => {
        const at = item.episodes.findIndex((e) => e.key === track.key);
        const after = at >= 0 ? item.episodes[at + 1] : undefined;
        if (!after) return null;
        return {
          key: after.key,
          subtitle: [epLabel(after.season, after.episode), after.title].filter(Boolean).join(' · '),
          season: after.season,
          episode: after.episode,
          durationSec: after.seconds ?? 0,
        };
      })(),
    );
  });

  // The player's own flags: playing on after the app leaves the foreground, and the lock-screen card that
  // makes that state visible (and pausable) instead of mysterious.
  useEffect(() => {
    try {
      player.staysActiveInBackground = background;
      player.showNowPlayingNotification = background;
    } catch {
      // A player that is not ready yet takes these on the next mount; they are properties, not events.
    }
  }, [player, background]);

  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (isPlaying && nowPlaying?.needsStream) console.log('[play] stream is playing');
    // The outro countdown only runs while the film is actually running, so it needs this.
    setPlayingNow(isPlaying);
    // A stop cancels any start that was still pending. `wantPlay` is the deferred autoplay for an episode somebody
    // chose, and without this it survives a pause: the stream becomes ready afterwards and the player starts on its
    // own — a play that nobody asked for, arriving after somebody had already stopped it.
    if (!isPlaying) setWantPlay(false);
    // A play or a pause is the clearest shared action there is, and this event is the only hook into it that does
    // not depend on the platform's own controls: the player draws those itself (PLAYER-UI-SPEC.md).
    //
    // The room ignores it when the change was the room's own doing, because `noteLocal` is only reached through a
    // person or the system — the party's own `play()`/`pause()` calls arrive inside a suppression window and are
    // filtered there rather than here. A rebuffer is filtered here, because a stalled player reports "not playing"
    // on some platforms without anybody having pressed anything.
    if (playerStatus.current !== 'loading') party.noteLocal(isPlaying);
  });

  /**
   * A continue card asks for the item first and the episode second: the card knows an episode key, and the
   * item is what turns that key back into a playable row. So the key is parked, and this plays it once the
   * item arrives.
   */
  // Leaving the Videos screen (or this screen being replaced) must not leave audio playing behind another
  // screen, which is the hardest kind of bug to find from the outside.
  useEffect(
    () => () => {
      try {
        player.pause();
      } catch {
        // Already stopped.
      }
      void flushProgress();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    const wanted = pendingPlayKey.current;
    if (!wanted || !item) return;
    const episode = item.episodes.find((e) => e.key === wanted);
    if (!episode) return;
    pendingPlayKey.current = '';
    playEpisode(episode);
    // playEpisode closes over the item this effect has just received.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  /**
   * Arriving from a party link: the episode the sender was on, at the moment they were at.
   *
   * The countdown is deliberate (WATCH-PARTY-INVITES.md §3b.1): a film silently jumping to 12:04 is worse than a
   * pause, so the start is announced and can be stopped. Stop is the existing control on the resolving row.
   */
  useEffect(() => {
    const start = pendingStart.current;
    if (!start || !item) return;
    pendingStart.current = null;
    const episode =
      item.episodes.find((e) => e.season === start.season && e.episode === start.episode) ??
      item.episodes[0];
    if (!episode) return;
    const at = Math.max(0, Math.round(start.positionSec));
    const clock = at > 0 ? Math.floor(at / 60) + ':' + String(at % 60).padStart(2, '0') : '';
    setResolving(
      start.playing
        ? clock
          ? 'Starting at ' + clock + ' — tap Stop to cancel'
          : 'Starting…'
        : clock
          ? 'Ready at ' + clock + ' — waiting for the room'
          : 'Waiting for the room',
    );
    if (startTimer.current) clearTimeout(startTimer.current);
    startTimer.current = setTimeout(() => {
      startTimer.current = null;
      setResolving('');
      // Parked where the sender was; whether it rolls is the room's call, not the link's.
      startPaused.current = !start.playing;
      playEpisode(episode, at);
    }, 3000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  /**
   * Arriving with a room code.
   *
   * Two shapes reach here: a link that carries an item (the room is joined as well, and the item opens from
   * `open`), and a bare code somebody read out loud or pasted, where the room's first state message is what says
   * what to play. Both join; only the first has something to open before the broker answers.
   */
  useEffect(() => {
    const wanted = typeof routeParams.party === 'string' ? routeParams.party : '';
    if (!wanted || joinedRoute.current === wanted) return;
    // A code, or a whole link: a person can paste either, and `parseInvite` is the one place that knows the
    // difference.
    const invite = parseInvite(wanted);
    if (!invite) return;
    joinedRoute.current = wanted;
    party.join(invite.code);
    // party.join is stable; re-running on it would rejoin the same room on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeParams.party]);

  useEffect(() => {
    const wanted = typeof routeParams.open === 'string' ? routeParams.open : '';
    if (wanted && openedFromRoute.current !== wanted) {
      openedFromRoute.current = wanted;
      setTab('search');
      const seconds = Number(routeParams.t ?? 0);
      // The P0 repair that mattered most: a link's timestamp is the *sender's*, and by the time it is opened it is
      // stale. `sentAt` has ridden in the link since the first version and was dropped on the way in, which is how
      // two phones landed on the same episode minutes apart and stayed there.
      //
      // Elapsed time is only added when the sender was still playing, because a party now starts with the host
      // paused: adding travel time to a pause would put the guest ahead of the place the host is waiting at.
      const wasPlaying = routeParams.p === '1';
      const sentAt = Number(routeParams.at ?? 0);
      const elapsed = wasPlaying && sentAt > 0 ? Math.max(0, (Date.now() - sentAt) / 1000) : 0;
      pendingStart.current =
        routeParams.play === '1'
          ? {
              season: routeParams.s != null ? Number(routeParams.s) : null,
              episode: routeParams.e != null ? Number(routeParams.e) : null,
              positionSec: (Number.isFinite(seconds) ? seconds : 0) + elapsed,
              playing: wasPlaying,
            }
          : null;
      void openItem(wanted);
    }
    // openItem closes over state that changes every render; re-running on it would reopen the item
    // on every keystroke elsewhere on the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeParams.open]);

  useEffect(() => {
    let alive = true;
    loadVideoPrefs().then((p) => {
      if (!alive) return;
      setAutoplay(p.autoplay);
      setBackground(p.background);
    });
    // The shelves are chosen per mount, never per render, so scrolling or opening the player cannot
    // change them.
    void continueWatching().then((entries) => alive && setWatched(entries));
    void listSavedParties().then((list) => alive && setSavedParties(list));
    // Shelves arrive one at a time and each is drawn the moment it lands, in their fixed order — the
    // front page used to wait for the slowest of twelve requests before showing anything.
    void openDecks((shelf) => {
      if (!alive) return;
      setDeckLoading(false);
      setDecks((prev) => {
        const next = prev.filter((d) => d.id !== shelf.id).concat(shelf);
        next.sort((a, b) => deckRank(a.id) - deckRank(b.id));
        return next;
      });
    })
      .then((found) => {
        if (!alive) return;
        setDecks(found);
        setDeckLoading(false);
      })
      .catch(() => alive && setDeckLoading(false));
    // The registry sweep resolves two fixtures per provider for the health table. It used to start with
    // the shelves and compete with them; six seconds later it cannot.
    const sweepTimer = setTimeout(() => {
      // The sweep resolves each provider directly, which a browser cannot do: measured, only Rivestream answers
      // with `Access-Control-Allow-Origin` — the other APIs send none, so in a page every one of them fails as a
      // cross-origin refusal before a provider is reached. That is what the earlier log's "all no but rivestream"
      // was: the browser's same-origin policy, not provider health, so the sweep is not run here. The web build
      // resolves through the local proxy (`npm run web`), whose own order is the registry's.
      if (Platform.OS === 'web') {
        console.log('[sources] sweep skipped on web: providers are reached through the local proxy');
        return;
      }
      void sweepProviders()
        .then((results) => {
          if (!alive) return;
          console.log('[sources] sweep: ' + results.map((r) => r.id + '=' + (r.ok ? 'ok' : 'no')).join(', '));
        })
        .catch(() => {});
    }, 6000);
    return () => {
      alive = false;
      clearTimeout(sweepTimer);
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  /** ⟳ on one shelf: a different list of that kind in its place, without touching the others. */
  /**
   * The pill on a rail: the same shelf in its next mode (popular → top rated → trending → popular), so the
   * shelf answers three different questions without the rail ever moving or the label ever lying.
   */
  async function cycle(shelf: Deck) {
    const next = await cycleShelf(shelf.id, shelf.mode);
    if (!next) return;
    setDecks((prev) => prev.map((d) => (d.id === shelf.id ? next : d)));
  }

  function toggleAutoplay(on: boolean) {
    setAutoplay(on);
    void saveVideoPrefs({ autoplay: on, background });
  }

  function toggleBackground(on: boolean) {
    setBackground(on);
    void saveVideoPrefs({ autoplay, background: on });
  }

  // ---------- source watchdog ----------
  // These sites rotate servers on their own, but a chosen server can sit on a spinner forever. Ask
  // the page whether a <video> is actually running, and fall through to the next source otherwise.

  /**
   * Move to the next episode in the playlist, once.
   *
   * Shared by the end-of-file listener and the credits countdown, so both take the identical path — including the
   * fullscreen case, where the platform's native player is in front of the app's UI and only a listener plus a
   * swap that does not wait on a promise behaves itself.
   *
   * `replace()` rather than `replaceAsync()`: it hands the new source to the player immediately. Awaiting a promise
   * while a native fullscreen player is up is the thing most likely to drop out of fullscreen, and the countdown has to
   * work in fullscreen — that is the whole point of offering it there.
   */
  function advanceEpisode(): boolean {
    // Both the platform's end event and the position watcher below notice the end, and either may arrive
    // first. Without this an episode could be skipped as easily as advanced.
    if (advancedFor.current === episodeUri) return false;
    if (!playlist || playlist.index + 1 >= playlist.tracks.length) return false;
    const index = playlist.index + 1;
    const next = playlist.tracks[index];
    setPlaylist({ tracks: playlist.tracks, index });
    // The next row may be an embed page rather than a media file; that has to go through play().
    if (next.needsStream || !isDirectMediaUrl(next.uri)) {
      advancedFor.current = episodeUri;
      void play(playlist.tracks, index);
      return true;
    }
    advancedFor.current = episodeUri;
    setWantPlay(true);
    try {
      player.replace(next.uri, true);
      player.play();
    } catch (e) {
      console.log('[play] could not advance in place: ' + (e instanceof Error ? e.message : String(e)));
      void play(playlist.tracks, index);
    }
    return true;
  }

  // When an episode ends, start the next one. This runs as a native listener, so it also works in
  // fullscreen on Android, where the rest of the JavaScript is paused.
  useEventListener(player, 'playToEnd', () => {
    if (!autoplay) return;
    advanceEpisode();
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
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    setTab(next);
    // Coming back to search with words still in the box asks again only when there is nothing to show.
    if (next === 'search' && query.trim() && results.length === 0) void runSearch(query);
  }

  /**
   * Typing: results start arriving before the search key is pressed.
   *
   * Debounced, because one request per keystroke is what makes as-you-type slower than a button. TMDB
   * answers one cheap request; the Archive runs a few tiers, so it gets a longer pause and needs three
   * characters. Commons stays on submit. `searchId` drops the answer of any search that a later
   * keystroke superseded, so an overtaken response can never overwrite the newer one.
   */
  function typeQuery(text: string) {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = null;
    if (tab !== 'search' || (source !== 'tmdb' && source !== 'archive')) return;
    const next = text.trim();
    const minLength = source === 'tmdb' ? 2 : 3;
    if (next.length < minLength) {
      if (results.length > 0) {
        setResults([]);
        setTotal(0);
      }
      setError('');
      return;
    }
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void runSearch(text);
    }, source === 'tmdb' ? 250 : 500);
  }


  function selectSource(next: VideoSource) {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    setSource(next);
    if (tab !== 'search') return;
    // Live and the Archive are browsed, not only looked up: picking them with an empty box lists what
    // they have (channels / the Archive's most-watched films and community uploads). The other sources
    // with an empty box stay a decision rather than pulling a catalogue nobody asked for.
    if (next === 'live' || next === 'archive') {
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

  async function openItem(id: string, options: { keepParty?: boolean } = {}) {
    // One player, one video: opening something else must not leave the last stream open underneath it.
    // `keepParty` is passed straight through: the room moving a guest to another title must not end the room.
    stopPlaying({ keepParty: options.keepParty });
    setItem(null);
    setItemError('');
    setDescOpen(false);
    // A season chosen on one show means nothing on the next one, and a filter inherited silently would look like a
    // missing episode list.
    setSeasonFilter(null);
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


  /**
   * Leaving an item ends its video.
   *
   * Going back to the results used to hide the list and leave the player running, so audio carried on under
   * the results and the next thing tapped fought the stream that was still open. Back means back: stop the
   * player, keep the position, and only then show the results.
   */
  function closeItem() {
    stopPlaying();
    setItem(null);
    setItemError('');
    setItemLoading(false);
  }

  async function play(tracks: Track[], index: number) {
    const track = tracks[index];
    const token = ++playToken.current;
    // A new attempt starts clean: a refusal from the last one must not sit under a stream that now works.
    setPlayError('');
    setPlaylist({ tracks, index });
    // The old source is being replaced, not paused: stop it explicitly so a stream that is still connecting
    // cannot report status into the new one.
    try {
      player.pause();
    } catch {
      // A player that is already idle has nothing to pause.
    }
    // Frontside rows are player pages, not media files. Read the real stream out of the page in the
    // hidden browser — the person only sees it if the site asks for a human check — and play that
    // in the app's own player.
    if (track.needsStream && !savedByKey.has(track.key)) {
      setWantPlay(false);
      player.pause();
      setWebPage(null);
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
        // Four different failures end here, and they have four different fixes, so the sentence has to name the right
        // one. Reporting them all as "a browser is not allowed" is what sent somebody hunting a CORS problem when the
        // real answer was "the proxy is not running" — the whole reason `proxyOutcome` exists.
        //
        // The background is measured: `vidlink.pro` and `vixsrc.to` answer their JSON API with **no
        // `Access-Control-Allow-Origin` header**, and their CDNs additionally want a `Referer`, a forbidden header a
        // page cannot set. `Alert.alert` is an empty function under react-native-web, so this is the only channel
        // that reaches a browser.
        let webWhy: string;
        switch (proxyOutcome()) {
          case 'unreachable':
            webWhy =
              'The proxy at ' + webProxyBase + ' did not answer. Start it in the project folder with: ' +
              'node --experimental-strip-types tools/web-proxy/server.ts — then reload this page.';
            break;
          case 'refused':
            webWhy =
              'The proxy answered but no provider had this episode. Try another episode, or another title — ' +
              'the providers do not list everything.';
            break;
          case 'ok':
            webWhy = 'The stream resolved but could not be played. Try another episode, or another title.';
            break;
          default:
            webWhy = 'No provider answered for this episode. Try another episode, or another title.';
        }
        setPlayError(
          Platform.OS === 'web'
            ? webWhy
            : 'No provider answered for this episode. Try another episode, or another title.',
        );
        if (Platform.OS !== 'web') {
          Alert.alert(
            'Could not start this one',
            'No provider answered for this episode. Try another episode, or another title.',
            // `keepParty`: a guest who cannot play this episode stays in the room instead of being ejected from it.
            [{ text: 'OK', onPress: () => stopPlaying({ keepParty: true }) }],
          );
        }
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
          contentType: stream.kind === 'hls' || isPlaylist(stream.url) ? 'hls' : undefined,
        });
        if (token !== playToken.current) return;
        player.play();
        return;
      } catch (e) {
        console.log('[play] the player refused the stream: ' + (e instanceof Error ? e.message : String(e)));
        setWantPlay(false);
        // Same reasoning as a refused resolve: this side failed to play, which must not remove it from the room.
        stopPlaying({ keepParty: true });
        // `stopPlaying` clears the message, so the refusal is set after it — and only on the web, where there is no
        // alert to say it.
        if (Platform.OS === 'web') {
          setPlayError('The player refused this stream. Browser playback of these sources is not supported.');
        }
        return;
      }
    }
    // The frontsides hand back embed and provider *pages*, not media files. expo-video would fail on
    // those, so they go to the in-app browser, which can actually play them.
    if (!isDirectMediaUrl(track.uri)) {
      setWantPlay(false);
      player.pause();
      setWebPage(track.uri);
      return;
    }
    setWebPage(null);
    setWantPlay(true);
    try {
      // A live channel can demand a User-Agent or Referer; the row carries them since the list stopped
      // dropping those streams, and they have to ride on the media request itself.
      await player.replaceAsync(
        track.headers
          ? { uri: track.uri, headers: track.headers, contentType: isPlaylist(track.uri) ? 'hls' : undefined }
          : track.uri,
      );
      player.play();
    } catch (e) {
      setPlaylist(null);
      Alert.alert('Could not play this video', e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * The party, in three moves: start a room here, share the invitation, open whatever the room is playing.
   *
   * P0 was "a link, not a room". P0's own spec (`WATCH-PARTY.md` §6) said the host's player **pauses** when the
   * room is created; the first version did not, so the host kept watching while the message travelled and the gap
   * the invitation was supposed to close opened again behind it. That is the first of the repairs below.
   */
  function shareParty(code: string, positionSec: number) {
    const invite = {
      code,
      itemId: item?.id ?? '',
      season: nowPlaying?.season ?? null,
      episode: nowPlaying?.episode ?? null,
      positionSec,
      sentAt: Date.now(),
      // The host is paused at this point, and the flag has to say so: a guest that auto-plays into a paused room
      // is the mirror of the bug this whole change is fixing.
      playing: false,
    };
    const message = shareMessage(invite, item?.title);
    if (Platform.OS === 'web') {
      // Edge and Chrome on Windows have their own share sheet, which react-native-web hands over to. Where they
      // do not, React Native Web's Alert is an empty function - so the fallback has to use the browser's own
      // dialog, and copying the invitation is what makes it usable on a phone.
      void Share.share({ message }).catch(() => {
        const nav = (globalThis as { navigator?: { clipboard?: { writeText?: (t: string) => Promise<void> } } })
          .navigator;
        void nav?.clipboard?.writeText?.(message).catch(() => {});
        (globalThis as { alert?: (m: string) => void }).alert?.(
          'Invitation copied to the clipboard. Send it to your phone and open it there:\n\n' + message,
        );
      });
      return;
    }
    void Share.share({ message }).catch(() => {
      // A cancelled share sheet is not an error worth reporting.
    });
  }

  /**
   * Reopen a saved party from the shelf — no code typed.
   *
   * The room is started on the same code and seeded with what that party was watching, so this device is the
   * one holding the state until somebody else joins. That is what "persistent with nobody in it" means here:
   * a saved code that can always be opened again.
   */
  function resumeParty(saved: SavedParty) {
    if (!party.resume(saved.code, { intent: saved.intent, position: 0, playing: false })) {
      void removeParty(saved.code).then(setSavedParties);
      return;
    }
    setPartyError('');
    setPartyOpen(false);
    pendingStart.current = {
      season: saved.intent.season,
      episode: saved.intent.episode,
      positionSec: 0,
      playing: false,
    };
    void openItem(saved.intent.itemId, { keepParty: true });
    void touchParty(saved.code).then(setSavedParties);
  }

  /** Deleting is anyone's to do: the close goes to the room so every listening copy goes with it. */
  function deleteSavedParty(saved: SavedParty) {
    const doIt = () => {
      if (party.active && party.code === saved.code) party.close();
      else announcePartyClosed(saved.code);
      void removeParty(saved.code).then(setSavedParties);
    };
    if (Platform.OS === 'web') {
      const ask = (globalThis as { confirm?: (m: string) => boolean }).confirm;
      if (ask?.('Delete this watch party for everyone who joined?')) doIt();
      return;
    }
    Alert.alert('Delete this watch party?', 'Everyone who joined will lose it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: doIt },
    ]);
  }

  /** Start a room on what is playing *right now*, then spread it. */
  function beginParty() {
    if (!item || !nowPlaying) {
      setPartyError('Open an episode first — a party starts from what is playing.');
      return;
    }
    // Pause first, then read the position: the room's starting moment is the one the host is standing on, not one
    // it has already left. This also means the guest's elapsed-time correction has nothing to add.
    try {
      player.pause();
    } catch {
      // Not playing is the desired state anyway.
    }
    const positionSec = Math.max(0, player.currentTime || 0);
    try {
      const code = party.start({
        intent: { itemId: item.id, season: nowPlaying.season ?? null, episode: nowPlaying.episode ?? null },
        position: positionSec,
        playing: false,
      });
      // The sheet is deliberately **not** closed first. Dismissing a modal and presenting the system share sheet in
      // the same tick is the racy combination on iOS — one controller is still animating out while the other is
      // asked to present — and it fails by doing nothing, which is indistinguishable from a dead button. A share
      // sheet over an open modal is the normal, supported case. The sheet also stays useful: it shows the code.
      setPartyError('');
      shareParty(code, positionSec);
    } catch (e) {
      // Starting a room is a few object constructions and a socket; if any of it throws, the person must be told
      // here rather than left pressing a button that appears to do nothing.
      setPartyError('Could not start the party: ' + (e instanceof Error ? e.message : String(e)));
    }
  }

  function reshareParty() {
    if (!party.active) return;
    shareParty(party.code, Math.max(0, player.currentTime || 0));
  }

  /**
   * The room is showing something this screen is not: open it.
   *
   * Opening is the screen's job, not the hook's, because the item path, the episode list and the player are all
   * here. The seek is parked rather than applied: the player has no asset yet, and `pendingSeek` is the existing
   * mechanism that waits for `readyToPlay`.
   */
  function openFromParty(intent: PartyIntent, seekTo: number, playing: boolean) {
    if (!intent.itemId) return;
    const at = Math.max(0, Math.round(seekTo));
    const sameItem = item?.id === intent.itemId;
    if (sameItem) {
      const ep =
        item.episodes.find((e) => e.season === intent.season && e.episode === intent.episode) ?? item.episodes[0];
      // Already on this episode: the drift loop is the right tool, and re-opening would restart the buffer.
      if (ep && nowPlaying?.key !== ep.key) {
        startPaused.current = !playing;
        playEpisode(ep, at);
      }
      return;
    }
    pendingStart.current = { season: intent.season, episode: intent.episode, positionSec: at, playing };
    // The room is driving: this open must not end the room it came from.
    void openItem(intent.itemId, { keepParty: true });
  }

  /**
   * Skip the title sequence.
   *
   * A seek, not a new playback, so in a party it is a *shared* seek: the room is told immediately rather than waiting
   * for the drift loop to notice the jump a second later, and everyone skips to the same frame.
   */
  function skipIntro() {
    const intro = segments?.intro;
    if (!intro) return;
    try {
      player.currentTime = intro.end;
    } catch {
      return;
    }
    setFlagsFor({ uri: episodeUri, intro: false, outro: inOutro });
    if (party.active) party.noteLocal();
  }

  /**
   * Start the next episode now.
   *
   * The same path the automatic advance takes, plus the room's intent — otherwise a party would each resolve its own
   * idea of "next" and drift apart at every episode boundary.
   */
  function playNextNow() {
    const tracks = playlist?.tracks;
    const index = (playlist?.index ?? 0) + 1;
    if (!tracks || index >= tracks.length) return;
    const next = tracks[index];
    if (party.active && item) {
      party.noteIntent({ itemId: item.id, season: next.season ?? null, episode: next.episode ?? null });
    }
    setNextIn(null);
    advanceEpisode();
  }

  /**
   * Open an episode, at either its remembered position or one that was asked for.
   *
   * `forcePositionSec` exists because of a subtle ordering trap: the remembered-position logic below *overwrites*
   * `pendingSeek`, so a caller that parked a party's timestamp before calling this had it silently replaced by
   * wherever the person had last got to. Both a link and a room's intent need the asked-for position to win — it is
   * the whole point of them — so it is passed in rather than set beforehand.
   */
  function playEpisode(ep: Episode, forcePositionSec?: number) {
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
        duration: e.seconds,
        headers: e.headers,
      };
    });
    if (forcePositionSec != null) {
      // A seek to the first couple of seconds is indistinguishable from starting at zero.
      pendingSeek.current = forcePositionSec > 2 ? forcePositionSec : null;
    } else {
      // An episode that was left part-way through starts where it was left.
      const stored = watched.find((w) => w.key === ep.key);
      if (stored && stored.durationSec > 0 && stored.positionSec > 10 && stored.positionSec < stored.durationSec - 45) {
        pendingSeek.current = stored.positionSec;
      } else {
        pendingSeek.current = null;
      }
    }
    // In a room, an episode advance is a new *intent*, not a seek (§4.6): everyone resolves it themselves and both
    // sides start from zero. The hook ignores this when the room already asked for the episode, so a guest
    // following the host does not echo it back.
    if (party.active) {
      party.noteIntent({ itemId: item.id, season: ep.season ?? null, episode: ep.episode ?? null });
    }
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

  /**
   * Stop the player.
   *
   * `keepParty` exists because "stop the video" and "leave the room" are not the same thing, and conflating them broke
   * the party in two ways. When the room tells a guest to move to a different title, that goes through `openItem`,
   * which stops the last stream first — and that used to leave the room the guest had just been driven into. And when
   * a guest's own side cannot play an episode, `WATCH-PARTY-INVITES.md` §5 is explicit that they *stay in the room*
   * while the others carry on; leaving on a failed resolve violates it.
   *
   * So: a person closing the player leaves the room, and the app moving itself around does not.
   */
  function stopPlaying(options: { keepParty?: boolean } = {}) {
    playToken.current++;
    reread.current.clear();
    if (startTimer.current) {
      clearTimeout(startTimer.current);
      startTimer.current = null;
    }
    // Leaving is the last chance to record where it got to.
    void flushProgress().then(() => continueWatching().then(setWatched));
    // Closing the player is leaving the room. The other side finds out from the `bye`, or from 18 s of silence
    // (§4.1) if it never arrives — either way the room closes itself rather than waiting on a dead link.
    if (!options.keepParty && party.active) party.leave();
    setPartyOpen(false);
    setPlayError('');
    startPaused.current = false;
    setWantPlay(false);
    player.pause();
    setPlaylist(null);
    setWebPage(null);
    setResolving('');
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

  /** The round play control on an episode row: the row's primary action, sized to be hit. */
  function playControl(ep: Episode) {
    const playing = nowPlaying?.key === ep.key;
    return (
      <Pressable
        onPress={() => playEpisode(ep)}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={(playing ? 'Playing ' : 'Play ') + (ep.title || 'this episode')}
        style={[styles.playBtn, { backgroundColor: playing ? vt.accent : vt.surfaceAlt, borderColor: vt.hairline }]}
      >
        <Text style={{ color: playing ? vt.accentInk : vt.text, fontSize: 13, fontWeight: '800' }}>
          {playing ? '❚❚' : '▶'}
        </Text>
      </Pressable>
    );
  }

  /**
   * The download symbol beside it. A player page is HTML, not a file — but a catalogue episode can still be
   * downloaded, because a provider will hand over the file the player would have streamed, so the symbol is
   * real for those too and resolves first.
   */
  function downloadIcon(ep: Episode) {
    if (savedByKey.has(ep.key)) {
      return (
        <View style={styles.iconBtn}>
          <Text style={{ color: vt.success, fontSize: 15, fontWeight: '800' }}>✓</Text>
        </View>
      );
    }
    const st = dl[ep.key];
    if (st && st.error) {
      return (
        <Pressable onPress={() => void downloadEpisode(ep)} hitSlop={6} style={styles.iconBtn} accessibilityLabel="Retry download">
          <Text style={{ color: vt.danger, fontSize: 15, fontWeight: '800' }}>↻</Text>
        </Pressable>
      );
    }
    if (st && st.pct < 100) {
      return (
        <Pressable onPress={() => void cancelDownload(ep.key)} hitSlop={6} style={styles.iconBtn} accessibilityLabel="Cancel download">
          <Text style={{ color: vt.accent, fontSize: 11, fontWeight: '800' }}>
            {st.queued ? '•••' : st.pct + '%'}
          </Text>
        </Pressable>
      );
    }
    if (preparing === ep.key) {
      return (
        <View style={styles.iconBtn}>
          <ActivityIndicator size="small" color={vt.muted} />
        </View>
      );
    }
    return (
      <Pressable onPress={() => void downloadEpisode(ep)} hitSlop={6} style={styles.iconBtn} accessibilityLabel="Download">
        <Text style={{ color: vt.muted, fontSize: 16, fontWeight: '700' }}>⤓</Text>
      </Pressable>
    );
  }

  // ---------- player ----------

  const many = !!playlist && playlist.tracks.length > 1;

  /**
   * What is playing, in one line: the episode, what can be done about it, the party, and what comes next.
   *
   * Skip intro and Next episode sit immediately beside the title because they are about *that* episode — the row a
   * person is already reading is where the action belongs, and a second row for two buttons that appear for thirty
   * seconds was more furniture than the player needed. They exist only in windowed viewing by construction: in
   * fullscreen the system player is in front of this UI.
   *
   * The party control sits between them and the "Next:" preview because that is the sentence a person reads — *we are
   * on this one, join me, then there is that one*. It is also deliberately **not** part of the video element: the stage
   * below disappears whenever the stream cannot start (a browser the catalogue refuses, a provider that is down), and
   * a control that vanishes with the picture is a control nobody can reach at the moment they most want it.
   */
  const nowBlock = nowPlaying && !resolving && (
    <View style={[styles.nowRow, { backgroundColor: vt.surface }]}>
      {/* The title takes only the width it needs, so the two controls sit immediately after it on the left rather than
          being pushed to the far right by a title that claims the whole row. A spacer after them keeps the party and
          the look-ahead where they were. */}
      <Text numberOfLines={1} style={{ flexShrink: 1, maxWidth: '46%', color: vt.text, fontWeight: '600', fontSize: 13 }}>
        {nowPlaying.title}
      </Text>
      {inIntro && (
        <Pressable
          onPress={skipIntro}
          accessibilityRole="button"
          accessibilityLabel="Skip intro"
          style={[styles.skipBtn, { backgroundColor: vt.accent, borderColor: vt.accent }]}
        >
          <Text style={{ color: vt.accentInk, fontWeight: '800', fontSize: 11 }}>Skip intro</Text>
        </Pressable>
      )}
      {(inOutro || nearEnd) && hasNext && (
        /* One box, two targets: the label takes the whole of it and starts the next episode, and the ✕ sits inside the
           same box so cancelling is where the thing that is about to happen appears. */
        <View style={[styles.nextBox, { backgroundColor: vt.surfaceAlt, borderColor: vt.hairline }]}>
          <Pressable onPress={playNextNow} accessibilityRole="button" accessibilityLabel="Next episode" style={styles.nextLabel}>
            <Text style={{ color: vt.text, fontWeight: '800', fontSize: 11 }}>
              {nextIn != null ? (cramped ? 'Next in ' + nextIn + 's' : 'Next episode in ' + nextIn + 's') : 'Next episode'}
            </Text>
          </Pressable>
          {nextIn != null && (
            <>
              <View style={{ width: StyleSheet.hairlineWidth, alignSelf: 'stretch', backgroundColor: vt.hairline }} />
              <Pressable
                onPress={() => setNextIn(null)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Stay on this episode"
                style={styles.nextX}
              >
                <Text style={{ color: vt.muted, fontSize: 11, fontWeight: '800' }}>✕</Text>
              </Pressable>
            </>
          )}
        </View>
      )}
      {/* Everything after this point is right-aligned: the skip controls belong beside the title, the party and the
          look-ahead do not. */}
      <View style={{ flex: 1 }} />
      <Pressable
        onPress={() => setPartyOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={party.active ? 'Watch party' : 'Watch together'}
        style={[
          styles.partyButton,
          party.active
            ? { backgroundColor: vt.success + '22', borderColor: vt.success + '66' }
            : { backgroundColor: vt.accent + '1F', borderColor: vt.accent + '55' },
        ]}
      >
        {/* Inside a party the control stops being an invitation and becomes the room's status: the row is where a
            person looks while watching, so it is where the truth about being in sync belongs. */}
        <Text
          numberOfLines={1}
          style={{
            color: party.active ? vt.success : vt.accent,
            fontWeight: '700',
            fontSize: 11,
          }}
        >
          {party.active ? '● ' + (partyChipLabel(party.status, party.behind) || 'Party') : 'Watch together'}
        </Text>
      </Pressable>
      {/* The look-ahead is the first thing to give up when the row is tight, and it is dropped while the next-episode
          control is up: that control already names what it will start, and the row is carrying a title and two buttons
          by then. */}
      {many && !cramped && !(inOutro && hasNext) && (
        <Text numberOfLines={1} style={{ color: vt.muted, fontSize: 10, maxWidth: '26%' }}>
          {hasNext ? 'Next: ' + playlist.tracks[playlist.index + 1].title : 'Last episode'}
        </Text>
      )}
    </View>
  );

  const playerBlock = (
    <View style={{ backgroundColor: '#000' }}>
      {/* The stage only exists when there is something to put on it. After a refusal it would be a black rectangle
          with nothing behind it, so the row and the reason are what is left — which is more useful than a void. */}
      {nowPlaying && !webPage && !resolving && !playError && (
        // The platform decides what a stage is: a native view with the system's controls on a phone, a real <video>
        // element (with hls.js attached) in a browser. It is a component rather than a `<VideoView>` here because on
        // the web the element has to be handed to the player, and expo-video will not expose its own.
        <VideoStage player={player} style={styles.video} pip={background} />
      )}
      {nowBlock}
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
      <Pressable onPress={() => stopPlaying()} hitSlop={10}>
        <Text style={{ color: vt.text, fontWeight: '700' }}>Stop</Text>
      </Pressable>
    </View>
  );

  // ---------- item (film or show) ----------

  /** Every season the item has, in list order. A null entry is "no season": archive files, not episodes. */
  /**
   * Fetch the intro and credits windows for what is playing now.
   *
   * Fetched when an episode starts rather than when the item opens: a show's twenty episodes would be twenty lookups
   * for one that is being watched. Keyed on the episode's *page* URL, which carries the TMDB id the same way the
   * resolvers read it, so no new id plumbing is needed.
   *
   * Everything about it is optional. A downloaded file has no TMDB id, an unlisted episode has no segments, the proxy
   * may be down — each of those means the buttons never appear, which is the correct failure for a convenience.
   */
  useEffect(() => {
    const uri = nowPlaying?.uri;
    if (!uri) return;
    const tmdbId = showIdFromUrl(uri);
    if (!tmdbId) return;
    let alive = true;
    void fetchSkipSegments(tmdbId, nowPlaying?.season ?? null, nowPlaying?.episode ?? null).then((found) => {
      // The only state written here, and it is inside a callback: an answer that arrives after the person has moved on
      // is dropped rather than applied to a different episode.
      if (alive) setSegmentsFor({ uri, data: found });
    });
    return () => {
      alive = false;
    };
    // `nowPlaying` changes identity on every render of the playlist; the episode's own URL is what actually changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlaying?.uri]);

  // The season list below is built from `item`, so this stays where the item data is assembled.

  /**
   * Counts down to the next episode once the credits start.
   *
   * Armed by the playback event that *enters* the credits, not by an effect watching a flag: one timer per second,
   * each tick scheduling the next, and the advance itself in a callback. Nothing here runs while the film is paused,
   * because there is no timer at all then — a paused room cannot advance itself.
   */
  useEffect(() => {
    if (nextIn == null || !inOutro || !autoplay || !hasNext || !playingNow) return;
    if (nextIn <= 0) {
      const go = setTimeout(() => playNextNow(), 0);
      return () => clearTimeout(go);
    }
    const tick = setTimeout(() => setNextIn((n) => (n == null ? null : n - 1)), 1000);
    return () => clearTimeout(tick);
    // `playNextNow` closes over the playlist for this episode; the countdown only runs inside one credit roll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextIn, inOutro, autoplay, hasNext, playingNow]);

  const seasons: (number | null)[] = useMemo(() => {
    if (!item) return [];
    const seen = new Set<number | null>();
    for (const ep of item.episodes) seen.add(ep.season);
    return [...seen];
  }, [item]);

  const rows: Row[] = useMemo(() => {
    if (!item) return [];
    // Filtering to one season is what makes a twenty-season show readable: the list becomes one season's episodes
    // instead of a scroll through all of them. The per-season headings are then redundant, so they go.
    const episodes = seasonFilter == null ? item.episodes : item.episodes.filter((e) => e.season === seasonFilter);
    if (episodes.length < 2) return episodes.map((ep) => ({ type: 'ep' as const, ep }));
    const bySeason = new Map<number | null, Episode[]>();
    for (const ep of episodes) {
      const list = bySeason.get(ep.season) || [];
      list.push(ep);
      bySeason.set(ep.season, list);
    }
    const out: Row[] = [];
    const multiSeason = seasonFilter == null && bySeason.size > 1;
    for (const [season, eps] of bySeason) {
      if (multiSeason) out.push({ type: 'season', season, eps });
      for (const ep of eps) out.push({ type: 'ep', ep });
    }
    return out;
  }, [item, seasonFilter]);

  // A rail card: the title *on* the artwork, a score pill and the kind, which is what makes a shelf read as
  // streaming rather than as a list of links. The fade is eight stacked bands: no gradient library is
  // installed, and at 5.5% per band the step is invisible.
  function deckCard(entry: DeckItem) {
    const meta = [entry.year, entry.kind === 'movie' ? 'Film' : entry.kind === 'show' ? 'Show' : ''].filter(Boolean).join(' · ');
    return (
      <Pressable onPress={() => void openItem(entry.id)} style={{ width: RAIL_CARD_WIDTH, marginRight: 12 }}>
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
    // WATCH PARTIES — the one rail that is a way in rather than a suggestion. Sits above Continue
    // watching: a party somebody was invited to is the thing they came here to get back to.
    const partyRail = savedParties.length > 0 && (
      <View style={{ marginBottom: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, marginBottom: 10 }}>
          <Text
            numberOfLines={1}
            style={[styles.label, { color: vt.muted, flex: 1, paddingHorizontal: 0, marginTop: 0, marginBottom: 0 }]}
          >
            WATCH PARTIES
          </Text>
        </View>
        <FlatList
          horizontal
          data={savedParties}
          keyExtractor={(p) => p.code}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 18 }}
          initialNumToRender={4}
          windowSize={4}
          renderItem={({ item: saved }) => (
            <View style={{ width: RAIL_CARD_WIDTH, marginRight: 12 }}>
              <Pressable
                onPress={() => resumeParty(saved)}
                accessibilityRole="button"
                accessibilityLabel={'Rejoin watch party ' + saved.title}
              >
                <View style={[styles.deckArt, { backgroundColor: vt.surface, borderColor: vt.hairline }]}>
                  {saved.poster ? (
                    <Image source={{ uri: saved.poster }} style={{ width: '100%', height: '100%' }} />
                  ) : (
                    <Text style={{ color: vt.muted, fontWeight: '800', fontSize: 22 }}>
                      {saved.title.slice(0, 2).toUpperCase()}
                    </Text>
                  )}
                  <View pointerEvents="none" style={styles.deckFade}>
                    {Array.from({ length: 8 }).map((_, i) => (
                      <View
                        key={i}
                        style={{ flex: 1, backgroundColor: 'rgba(8,9,12,' + (0.055 * (i + 1)).toFixed(3) + ')' }}
                      />
                    ))}
                  </View>
                  <View style={styles.deckTitleBox} pointerEvents="none">
                    <Text numberOfLines={1} style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>
                      {saved.title}
                    </Text>
                    <Text numberOfLines={1} style={{ color: '#D8DCE6', fontSize: 11, marginTop: 2 }}>
                      {saved.subtitle}
                    </Text>
                  </View>
                </View>
                <Text numberOfLines={1} style={{ color: vt.muted, fontSize: 11, marginTop: 5 }}>
                  {party.active && party.code === saved.code ? 'In this room' : 'Rejoin · no code'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => deleteSavedParty(saved)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={'Delete watch party ' + saved.title}
                style={{
                  position: 'absolute',
                  top: 6,
                  right: 6,
                  width: 24,
                  height: 24,
                  borderRadius: 12,
                  backgroundColor: '#000000AA',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>{'\u2715'}</Text>
              </Pressable>
            </View>
          )}
        />
      </View>
    );

    if (deckLoading) {
      // Two rails of skeletons: the shape of what is coming, not a spinner over the whole screen.
      return (
        <View>
          {partyRail}
          {[0, 1].map((row) => (
            <View key={row} style={{ marginBottom: 18 }}>
              <View style={{ paddingHorizontal: 18, marginBottom: 10 }}>
                <View style={[styles.railSkeleton, { backgroundColor: vt.surface, width: 148, height: 12 }]} />
              </View>
              <View style={{ flexDirection: 'row', paddingHorizontal: 18 }}>
                {[0, 1, 2, 3].map((i) => (
                  <View
                    key={i}
                    style={[styles.railSkeleton, { backgroundColor: vt.surface, width: RAIL_CARD_WIDTH, marginRight: 12 }]}
                  />
                ))}
              </View>
            </View>
          ))}
        </View>
      );
    }
    if (decks.length === 0) {
      return (
        <View>
          {partyRail}
          <Text style={{ color: vt.muted, textAlign: 'center', padding: 32 }}>
            Couldn&apos;t load anything right now — tap ⟳ or reopen the screen.
          </Text>
        </View>
      );
    }
    // Continue watching sits above the shelves, because the one thing a person is most likely to want is the
    // thing they were already in the middle of.
    const resumeRail = watched.length > 0 && (
      <View style={{ marginBottom: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, marginBottom: 10 }}>
          <Text
            numberOfLines={1}
            style={[styles.label, { color: vt.muted, flex: 1, paddingHorizontal: 0, marginTop: 0, marginBottom: 0 }]}
          >
            CONTINUE WATCHING
          </Text>
        </View>
        <FlatList
          horizontal
          data={watched.filter((entry) => entry.itemId)}
          keyExtractor={(entry) => entry.key}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 18 }}
          initialNumToRender={4}
          windowSize={4}
          renderItem={({ item: entry }) => {
            const pct = progressShare(entry);
            return (
              <Pressable
                onPress={() => {
                  pendingPlayKey.current = entry.key;
                  void openItem(entry.itemId);
                }}
                style={{ width: RAIL_CARD_WIDTH, marginRight: 12 }}
                accessibilityRole="button"
                accessibilityLabel={'Continue ' + entry.title + ', ' + entry.subtitle}
              >
                <View style={[styles.deckArt, { backgroundColor: vt.surface, borderColor: vt.hairline }]}>
                  {entry.poster ? (
                    <Image source={{ uri: entry.poster }} style={{ width: '100%', height: '100%' }} />
                  ) : (
                    <Text style={{ color: vt.muted, fontWeight: '800', fontSize: 22 }}>
                      {entry.title.slice(0, 2).toUpperCase()}
                    </Text>
                  )}
                  <View pointerEvents="none" style={styles.deckFade}>
                    {Array.from({ length: 8 }).map((_, i) => (
                      <View key={i} style={{ flex: 1, backgroundColor: 'rgba(8,9,12,' + (0.055 * (i + 1)).toFixed(3) + ')' }} />
                    ))}
                  </View>
                  <View style={styles.deckTitleBox} pointerEvents="none">
                    <Text numberOfLines={1} style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>
                      {entry.title}
                    </Text>
                    <Text numberOfLines={1} style={{ color: '#D8DCE6', fontSize: 11, marginTop: 2 }}>
                      {entry.subtitle}
                    </Text>
                  </View>
                  {/* How far in, said as a bar as well as in words. An up-next card has not been started,
                      so it gets no bar rather than an empty one. */}
                  {pct > 0 && (
                    <View style={styles.resumeTrack}>
                      <View style={[styles.resumeFill, { width: pct + '%' }]} />
                    </View>
                  )}
                  {entry.upNext && (
                    <View style={[styles.deckBadge, { backgroundColor: vt.accent, left: 8, right: undefined }]}>
                      <Text style={{ color: vt.accentInk, fontSize: 10, fontWeight: '800' }}>UP NEXT</Text>
                    </View>
                  )}
                </View>
                <Text numberOfLines={1} style={{ color: vt.muted, fontSize: 11, marginTop: 5 }}>
                  {remainingLabel(entry)}
                </Text>
              </Pressable>
            );
          }}
        />
      </View>
    );

    // One rail per shelf, each swiped sideways. A rail shows five posters and hints at the rest, where a
    // grid of pairs showed four and pushed every other shelf below the fold.
    return (
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 12 }}>
        {partyRail}
        {resumeRail}
        {decks.map((shelf) => (
          <View key={shelf.id} style={{ marginBottom: 20 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, marginBottom: 10 }}>
              <Text
                numberOfLines={1}
                style={[styles.label, { color: vt.muted, flex: 1, paddingHorizontal: 0, marginTop: 0, marginBottom: 0 }]}
              >
                {(shelf.label + ' · ' + shelf.source).toUpperCase()}
              </Text>
              {/* A labelled button rather than a refresh glyph: it says what the shelf is showing now, and
                  the chevron says it will become something else. */}
              <Pressable
                onPress={() => void cycle(shelf)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={'Showing ' + MODE_LABEL[shelf.mode] + '. Switch to the next list.'}
                style={[styles.modePill, { backgroundColor: vt.surface, borderColor: vt.hairline }]}
              >
                <Text style={{ color: vt.text, fontSize: 12, fontWeight: '700' }}>{MODE_LABEL[shelf.mode]}</Text>
                <Text style={{ color: vt.muted, fontSize: 11, marginLeft: 5 }}>›</Text>
              </Pressable>
            </View>
            <FlatList
              horizontal
              data={shelf.items}
              keyExtractor={(entry) => entry.id}
              renderItem={({ item }) => deckCard(item)}
              // The rail ends in a door rather than a dead stop: everything in this category, in this mode,
              // loaded as far as the person keeps scrolling.
              ListFooterComponent={
                !shelf.hasMore ? undefined : (
                  <Pressable
                    onPress={() =>
                      router.push({
                        pathname: '/category',
                        params: { shelf: shelf.id, mode: shelf.mode },
                      })
                    }
                    style={[styles.seeAll, { width: RAIL_CARD_WIDTH, backgroundColor: vt.surface, borderColor: vt.hairline }]}
                    accessibilityRole="button"
                    accessibilityLabel={'See all ' + shelf.label}
                  >
                    <Text style={{ color: vt.text, fontSize: 22, fontWeight: '300' }}>›</Text>
                    <Text style={{ color: vt.text, fontSize: 12, fontWeight: '700', marginTop: 6, textAlign: 'center' }}>
                      See all
                    </Text>
                    <Text style={{ color: vt.muted, fontSize: 11, marginTop: 2, textAlign: 'center' }}>
                      {shelf.items.length}+
                    </Text>
                  </Pressable>
                )
              }
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 18 }}
              // Only what is on screen is mounted: ten rails of twenty posters is otherwise 200 images at once.
              initialNumToRender={5}
              windowSize={5}
              removeClippedSubviews
            />
            {shelf.stale ? (
              <Text style={{ color: vt.muted, fontSize: 12, textAlign: 'center', marginTop: 6 }}>
                Showing an older list.
              </Text>
            ) : null}
          </View>
        ))}
      </ScrollView>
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
              {[
                it.year,
                it.publicDomain ? 'Public domain' : '',
                // A show lists episodes; a film is one thing. Rows without a season number are files, and
                // calling those episodes would be wrong the other way round. When the catalogue supplied
                // the show's own counts (an Archive item borrowing TMDB's show data), those are the counts
                // a person means by the show's season and episode totals.
                single
                  ? formatDuration(single.seconds)
                  : it.seasonCount != null || it.episodeCount != null
                    ? [
                        it.seasonCount != null
                          ? it.seasonCount + (it.seasonCount === 1 ? ' season' : ' seasons')
                          : '',
                        it.episodeCount != null
                          ? it.episodeCount + (it.episodeCount === 1 ? ' episode' : ' episodes')
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : it.episodes.length +
                      ' ' +
                      (it.episodes.some((e) => e.season != null || e.episode != null) ? 'episodes' : 'videos'),
              ]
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
          {/* The season filter leads the row it filters. Only a multi-season item gets one: a film and a
              single-season show have nothing to choose between, and an always-present control that only ever has
              one option is worse than no control. */}
          {seasons.length > 1 && (
            <Pressable
              onPress={() => setSeasonPickerOpen(true)}
              style={[styles.chip, { backgroundColor: vt.surface, borderColor: vt.hairline }]}
              accessibilityRole="button"
              accessibilityLabel="Filter by season"
            >
              <Text style={{ color: vt.text, fontWeight: '700', fontSize: 13 }}>
                {seasonFilter == null ? 'All seasons' : seasonLabel(seasonFilter)} ▾
              </Text>
            </Pressable>
          )}
          {single ? (
            <>
              {smallButton('Play', () => playEpisode(single), true)}
              {isDirectMediaUrl(single.url) ? downloadIcon(single) : null}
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
      const label = seasonLabel(row.season);
      return (
        <View style={[styles.seasonRow, { borderColor: vt.hairline }]}>
          <Text style={{ color: vt.text, fontWeight: '700', fontSize: 16 }}>{label}</Text>
          {row.eps.some((e) => isDirectMediaUrl(e.url)) ? (
            <Pressable
              onPress={() => confirmDownload(row.eps, 'Download ' + label)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={'Download ' + label + (bytes ? ', ' + formatSize(bytes) : '')}
              style={[styles.seasonDownload, { backgroundColor: vt.surface, borderColor: vt.hairline }]}
            >
              <Text style={{ color: vt.muted, fontSize: 12, fontWeight: '700' }}>⤓</Text>
              <Text style={{ color: vt.text, fontSize: 12, fontWeight: '700', marginLeft: 5 }}>
                {(bytes ? formatSize(bytes) : 'Season')}
              </Text>
            </Pressable>
          ) : null}
          <View style={{ flex: 1 }} />
        </View>
      );
    }
    const ep = row.ep;
    const playing = nowPlaying?.key === ep.key;
    // The row is a card: a 16:9 still, the season/episode in the accent, then date · runtime · score, then
    // two lines of synopsis when there is one. A missing still falls back to the show's poster, so the list
    // never shows a grey hole.
    const still = ep.still || item?.thumb || '';
    const seen = watched.find((w) => w.key === ep.key);
    const pct = seen ? progressShare(seen) : 0;
    const meta = [
      shortDate(ep.airDate),
      formatDuration(ep.seconds),
      formatSize(ep.size),
      seen && !seen.upNext ? remainingLabel(seen) : '',
    ]
      .filter(Boolean)
      .join(' · ');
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
          {/* Only when it has actually been started: an empty bar on every row would say nothing. */}
          {pct > 0 && (
            <View style={[styles.rowTrack, { backgroundColor: vt.surfaceAlt }]}>
              <View style={[styles.rowFill, { width: pct + '%', backgroundColor: vt.accent }]} />
            </View>
          )}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {playControl(ep)}
          {downloadIcon(ep)}
        </View>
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
        {/* The right corner: close the player (or join a party when nothing is playing), then settings.
            Close lives up here rather than in a row of controls over the picture, and settings lives here rather
            than in that row too, which had grown to three controls. A switch is set once and then never touched; it
            does not belong where a thumb passes while watching. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18 }}>
          {nowPlaying ? (
            <Pressable
              onPress={() => stopPlaying()}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Close player"
            >
              <Text style={{ color: vt.text, fontWeight: '700', fontSize: 17 }}>✕</Text>
            </Pressable>
          ) : (
            /* Nothing playing, so this corner has nothing to close. It is where joining lives instead: a code that
               was read out loud has to have somewhere to be typed, on a phone that has not opened a video yet. */
            <Pressable
              onPress={() => setPartyOpen(true)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Join a watch party"
            >
              <Text style={{ color: party.active ? vt.success : vt.accent, fontWeight: '700', fontSize: 12 }}>
                {party.active ? '● Party' : 'Party'}
              </Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => setSettingsOpen(true)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Playback settings"
          >
            <Text style={{ color: vt.muted, fontSize: 17 }}>⚙</Text>
          </Pressable>
        </View>
      </View>

      {/* On the web the player is part of the episode list's header instead of sitting above it — see the FlatList
          below. That is what lets the page scroll the video away and let the seasons take the screen, which is how a
          video page behaves on a desktop. On a phone it stays pinned above the list, and on the web it stays here
          whenever there is no item list to be a header of (a downloaded video played from the shelf). */}
      {(!playerInList || !showingItem) && nowPlaying ? playerBlock : null}
      {resolvingBlock}
      {party.blocked && !resolving && (
        <View style={[styles.resolvingRow, { backgroundColor: vt.surface, borderColor: vt.hairline }]}>
          <Text style={{ flex: 1, color: vt.text, fontSize: 13, lineHeight: 19 }}>
            {Platform.OS === 'web'
              ? 'The browser is waiting for a tap before it will play — everyone else is running.'
              : 'Tap to start playback with the room.'}
          </Text>
          <Pressable onPress={() => party.tapToPlay()} hitSlop={10} accessibilityRole="button">
            <Text style={{ color: vt.accent, fontWeight: '800' }}>Tap to play</Text>
          </Pressable>
        </View>
      )}
      {!!playError && (
        <View style={[styles.resolvingRow, { backgroundColor: vt.surface, borderColor: vt.hairline }]}>
          <Text style={{ flex: 1, color: vt.text, fontSize: 13, lineHeight: 19 }}>{playError}</Text>
          <Pressable onPress={() => stopPlaying()} hitSlop={10}>
            <Text style={{ color: vt.text, fontWeight: '700' }}>Dismiss</Text>
          </Pressable>
        </View>
      )}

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
            ListHeaderComponent={
              <>
                {playerInList && nowPlaying ? playerBlock : null}
                {item ? itemHeader(item) : null}
              </>
            }
            extraData={[dl, saved, nowPlaying, descOpen, vt]}
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          />
        )
      ) : (
        <>
          {tab === 'home' ? (
            /* The front page: what to watch, not what to look for. Search used to be the same screen with the
               shelves only as its empty state, so coming back from a search meant emptying a box. They are two
               places now, and home is one tap from search. */
            <View style={{ flex: 1 }}>
              <View style={{ paddingHorizontal: 18 }}>
                <Pressable
                  onPress={() => selectTab('search')}
                  accessibilityRole="button"
                  accessibilityLabel="Search films and shows"
                  style={[styles.searchBar, { backgroundColor: vt.surface, borderColor: vt.hairline }]}
                >
                  <Text numberOfLines={1} style={[styles.searchInput, { color: vt.muted }]}>
                    Search films &amp; shows…
                  </Text>
                  <View style={styles.searchDir}>
                    <Text style={{ color: vt.text, fontWeight: '700', fontSize: 13 }}>Search</Text>
                  </View>
                </Pressable>
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 10 }}>
                  <Pressable onPress={() => selectTab('saved')} hitSlop={8}>
                    <Text style={{ color: vt.muted, fontSize: 13 }}>
                      {'Downloads' + (saved.length ? ' (' + saved.length + ')' : '')}
                    </Text>
                  </Pressable>
                </View>
              </View>
              {deckBlock()}
            </View>
          ) : tab === 'saved' ? (
            <>
              <View style={{ paddingHorizontal: 18, flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 10 }}>
                <Pressable onPress={() => selectTab('home')} hitSlop={8}>
                  <Text style={{ color: vt.muted, fontSize: 13 }}>‹ Back to browse</Text>
                </Pressable>
              </View>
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
            </>
          ) : (
            <>
              <View style={{ paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Pressable
                  onPress={() => selectTab('home')}
                  hitSlop={12}
                  accessibilityRole="button"
                  accessibilityLabel="Back to browse"
                >
                  <Text style={{ color: vt.text, fontSize: 20, fontWeight: '700', paddingHorizontal: 2 }}>‹</Text>
                </Pressable>
                <View style={[styles.searchBar, { flex: 1, backgroundColor: vt.surface, borderColor: vt.hairline }]}>
                  <TextInput
                    value={query}
                    onChangeText={typeQuery}
                    onSubmitEditing={() => {
                      if (debounceRef.current) {
                        clearTimeout(debounceRef.current);
                        debounceRef.current = null;
                      }
                      void runSearch(query);
                    }}
                    placeholder={PLACEHOLDERS[source] ?? 'Search movies & shows'}
                    placeholderTextColor={vt.muted}
                    returnKeyType="search"
                    autoCorrect={false}
                    autoFocus
                    style={[styles.searchInput, { color: vt.text }]}
                  />
                  <Pressable onPress={() => setPickerOpen(true)} hitSlop={8} style={styles.searchDir}>
                    <Text numberOfLines={1} style={{ color: vt.text, fontWeight: '700', fontSize: 13 }}>
                      {DIRECTORY_LABEL[source] ?? 'TMDB'} ▾
                    </Text>
                  </Pressable>
                </View>
              </View>
              <View style={{ paddingHorizontal: 18, flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 10 }}>
                <Pressable onPress={() => selectTab('saved')} hitSlop={8}>
                  <Text style={{ color: vt.muted, fontSize: 13 }}>
                    {'Downloads' + (saved.length ? ' (' + saved.length + ')' : '')}
                  </Text>
                </Pressable>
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
                  <Text style={{ color: vt.muted, textAlign: 'center', padding: 32 }}>
                    {query.trim()
                      ? 'Nothing found — try different words.'
                      : source === 'archive'
                        ? 'Search the Internet Archive for films, shows and community uploads.'
                        : 'Search for a film or show.'}
                  </Text>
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
            </>
          )}
        </>
      )}

      {/* A source that only exists as a browser page. Dormant while the resolvers answer with stream
          URLs, kept working for the day one of them does not. */}
      {webPage ? (
        <EmbedPlayer
          key={webPage + '#' + (playlist?.index ?? 0)}
          page={webPage}
          title={nowPlaying?.title}
          hasNext={hasNext}
          onNextSource={() => {
            const tracks = playlist?.tracks;
            const index = playlist?.index ?? 0;
            if (!tracks || index + 1 >= tracks.length) return false;
            void play(tracks, index + 1);
            return true;
          }}
          onClose={stopPlaying}
          palette={{ bg: vt.surface, text: vt.text, muted: vt.muted, danger: vt.danger }}
        />
      ) : null}

      {/*
        The sheets live here, at the root of the screen, and not inside the search branch where they started.

        That placement was a real bug rather than tidiness: the search branch is only rendered when no item is open,
        so the moment somebody opened a show or started an episode the party sheet and the settings sheet stopped
        existing. The buttons still flipped their state and nothing appeared — "the party button does not work once
        you are watching a video". A modal belongs to the screen, not to one of its tabs.
      */}

      {/* Playback preferences: the switches that used to hang under the video. */}
      <VideoSettingsSheet
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        autoplay={autoplay}
        onAutoplay={toggleAutoplay}
        background={background}
        onBackground={toggleBackground}
      />

      {/* The party: start, share, join, leave. One sheet, because a party is one thing. */}
      <PartySheet
        visible={partyOpen}
        onClose={() => {
          setPartyOpen(false);
          setPartyError('');
        }}
        party={party}
        canStart={!!item && !!nowPlaying}
        onStart={beginParty}
        onShare={reshareParty}
        startError={partyError}
      />

      {/* The season filter, for a show with more than one. */}
      <Modal
        visible={seasonPickerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSeasonPickerOpen(false)}
      >
        <Pressable style={styles.sheetBackdrop} onPress={() => setSeasonPickerOpen(false)}>
          <Pressable
            style={[styles.sheet, { backgroundColor: vt.bg, borderColor: vt.hairline }]}
            onPress={() => {}}
          >
            <Text style={[styles.label, { color: vt.muted }]}>SEASON</Text>
            {[null, ...seasons].map((option) => {
              const active = seasonFilter === option;
              return (
                <Pressable
                  key={option == null ? 'all' : 's' + option}
                  onPress={() => {
                    setSeasonFilter(option);
                    setSeasonPickerOpen(false);
                  }}
                  style={[styles.sheetRow, { borderColor: vt.hairline }]}
                >
                  <Text style={{ flex: 1, color: vt.text, fontWeight: active ? '800' : '600', fontSize: 15 }}>
                    {option == null ? 'All seasons' : seasonLabel(option)}
                  </Text>
                  {active ? <Text style={{ color: vt.text, fontSize: 15 }}>✓</Text> : null}
                </Pressable>
              );
            })}
          </Pressable>
        </Pressable>
      </Modal>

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
  railSkeleton: { aspectRatio: 2 / 3, borderRadius: 16 },
  // Progress: on the artwork of a resume card, and under the text of a started episode row.
  resumeTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: 'rgba(255,255,255,0.22)' },
  resumeFill: { height: 3, backgroundColor: '#E8A33D' },
  playBtn: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  iconBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  seasonDownload: { flexDirection: 'row', alignItems: 'center', paddingVertical: 5, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, marginLeft: 10 },
  rowTrack: { height: 3, borderRadius: 2, marginTop: 7, overflow: 'hidden' },
  rowFill: { height: 3, borderRadius: 2 },
  // The mode switch: big enough to hit, and labelled so it never reads as a refresh.
  // Barely there, but enough to read as a control rather than as a line of coloured text.
  partyButton: { paddingVertical: 4, paddingHorizontal: 9, borderRadius: 999, borderWidth: 1 },
  // Skip intro / next episode: transport buttons rather than labels, hit mid-film and briefly on screen.
  skipBtn: { paddingVertical: 5, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1 },
  // The next-episode box: the label and its ✕ share one outline, because the ✕ has to be exactly where the countdown
  // that it cancels is showing.
  nextBox: { flexDirection: 'row', alignItems: 'stretch', borderRadius: 10, borderWidth: 1, overflow: 'hidden' },
  nextLabel: { paddingVertical: 5, paddingHorizontal: 10 },
  nextX: { paddingVertical: 5, paddingHorizontal: 8, justifyContent: 'center' },
  modePill: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1 },
  seeAll: { aspectRatio: 2 / 3, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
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
  // ONE row, always. `nowrap` is the point: wrapping turned "a title and some controls" into two lines whenever the
  // skip buttons appeared, which reflowed the screen mid-episode. Everything in this row is sized to fit instead —
  // a smaller type than a second line.
  nowRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'nowrap', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  resolvingRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  // Full-screen in-app browser for embed / provider pages.
});
