// A player for the web build, shaped like `expo-video`'s.
//
// WHY THIS EXISTS
//
// `expo-video`'s web implementation assigns `source.uri` to a `<video>` element and stops there — no HLS, no headers,
// no loader hook. That is fine for a plain MP4 and useless for everything the catalogue actually serves: VixSrc
// answers with an HLS playlist for films *and for episodes* (measured: TMDB 1399 S1E1 falls through VidLink and comes
// back as HLS), and neither Edge nor Chrome can decode HLS natively. `hls.js` supplies the missing decoder, but it
// needs the `<video>` element itself, which is why this is a player rather than a patch.
//
// The point of the shape: `videos.tsx` asks its player for `currentTime`, `play()`, `pause()`, `playing`,
// `playbackRate`, `duration` and three events. If this object answers the same questions, the screen does not care
// which player it is talking to — and the party's drift loop, which reads exactly those, works unchanged.
//
// Web only. `usePlayer.web.ts` is the only importer, so Metro never puts `hls.js` in a phone bundle.

/* eslint-disable import/no-named-as-default, import/no-named-as-default-member --
   hls.js is a default-exported class whose documented API is its statics: `new Hls()`, `Hls.isSupported()`,
   `Hls.Events.MANIFEST_PARSED`, `Hls.ErrorTypes.NETWORK_ERROR`. The named imports the rule suggests do not exist for
   the statics, and this is the pattern the library's own README uses. */

import Hls from 'hls.js';

type VideoStatus = 'idle' | 'loading' | 'readyToPlay' | 'error';

type Payload = Record<string, unknown>;
type Listener = (payload: Payload) => void;
type Subscription = { remove: () => void };

/** What `expo-video`'s `replaceAsync` accepts, trimmed to what this app passes. */
type WebSource = string | { uri: string; contentType?: 'hls' };

export class WebPlayer {
  status: VideoStatus = 'idle';
  /** How often `timeUpdate` fires. The app sets this to 1 once a stream is ready. */
  timeUpdateEventInterval = 1;
  // Present because `videos.tsx` sets them; both mean nothing in a browser tab.
  staysActiveInBackground = false;
  showNowPlayingNotification = false;
  preservesPitch = true;
  /** Empty, deliberately: the app's English-audio picker says nothing when no tracks are declared. */
  availableAudioTracks: unknown[] = [];
  audioTrack: unknown = null;

  private video: HTMLVideoElement | null = null;
  private hls: Hls | null = null;
  private listeners = new Map<string, Set<Listener>>();
  private lastTimeEmit = 0;
  /** A source that arrived before the element did (the hook is created a render before the view mounts). */
  private pending: { uri: string; hls: boolean } | null = null;
  /** The source in use, so the element can be re-attached after the stage unmounts for a re-render. */
  private current: { uri: string; hls: boolean } | null = null;
  /** A seek asked for before the media is seekable, applied as soon as it is. */
  private queuedSeek: number | null = null;
  /** Subtitles are switched off once per source, never again, so a choice made in the menu survives. */
  private subtitlesDefaulted = false;

  // -------------------------------------------------------------------------------------------
  // The interface the app talks to

  addListener(event: string, listener: Listener): Subscription {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    const bucket = set;
    return {
      remove: () => {
        bucket.delete(listener);
      },
    };
  }

  get currentTime(): number {
    return this.video?.currentTime ?? 0;
  }

  set currentTime(value: number) {
    if (!Number.isFinite(value)) return;
    const v = this.video;
    // Before metadata a `<video>` has no seekable range and assigning `currentTime` throws on some browsers, which
    // would lose the position silently — and for a party guest that position is the whole point. Queue it instead.
    if (!v || v.readyState === 0) {
      this.queuedSeek = Math.max(0, value);
      return;
    }
    try {
      v.currentTime = Math.max(0, value);
    } catch {
      this.queuedSeek = Math.max(0, value);
    }
  }

  get playing(): boolean {
    const v = this.video;
    return !!v && !v.paused && !v.ended;
  }

  get duration(): number {
    const d = this.video?.duration ?? 0;
    return Number.isFinite(d) ? d : 0;
  }

  get playbackRate(): number {
    return this.video?.playbackRate ?? 1;
  }

  set playbackRate(rate: number) {
    if (!this.video) return;
    try {
      this.video.preservesPitch = this.preservesPitch;
      this.video.playbackRate = rate;
    } catch {
      // A rate the element refuses is still watchable, just not nudgeable.
    }
  }

  play(): void {
    const v = this.video;
    if (!v) return;
    void v.play().catch((e) => {
      // An autoplay policy rejects `play()` when the click is too far behind it — after a resolve, it can be. The
      // element keeps the browser's own controls, so the film is still one press away; this line is what makes that
      // diagnosable instead of looking like a dead episode.
      console.log('[web player] play() refused: ' + (e instanceof Error ? e.message : String(e)));
    });
  }

  pause(): void {
    this.video?.pause();
  }

  async replaceAsync(source: WebSource): Promise<void> {
    const uri = typeof source === 'string' ? source : source.uri;
    // `contentType: 'hls'` is the app's own signal, and the only reliable one: vixsrc playlists have no extension,
    // and a proxied playlist is `/playlist?url=…`, which has none either.
    const wantsHls = typeof source === 'object' && source?.contentType === 'hls';
    this.load(uri, wantsHls);
  }

  /** The fire-and-forget sibling, which the dormant embed path uses. */
  replace(source: WebSource): void {
    void this.replaceAsync(source);
  }

  // -------------------------------------------------------------------------------------------
  // Element lifecycle

  /** Called by the stage component on mount, and with null on unmount. */
  attach(video: HTMLVideoElement | null): void {
    if (this.video === video) return;
    this.detach();
    this.video = video;
    if (!video) return;

    video.addEventListener('loadedmetadata', this.onReady);
    video.addEventListener('canplay', this.onReady);
    video.addEventListener('playing', this.onPlaying);
    video.addEventListener('pause', this.onPause);
    video.addEventListener('waiting', this.onWaiting);
    video.addEventListener('timeupdate', this.onTimeUpdate);
    video.addEventListener('error', this.onError);

    // A source that arrived before the element, or one whose element went away for a re-render: either way the
    // element arrives empty and has to be given the stream again. Without this, hiding the stage once (which the
    // screen does while a stream resolves) left a blank box for the rest of the session.
    const source = this.pending ?? this.current;
    this.pending = null;
    if (source) this.load(source.uri, source.hls);
  }

  destroy(): void {
    this.detach();
    this.listeners.clear();
  }

  // -------------------------------------------------------------------------------------------
  // Internals

  private detach(): void {
    const v = this.video;
    if (v) {
      v.removeEventListener('loadedmetadata', this.onReady);
      v.removeEventListener('canplay', this.onReady);
      v.removeEventListener('playing', this.onPlaying);
      v.removeEventListener('pause', this.onPause);
      v.removeEventListener('waiting', this.onWaiting);
      v.removeEventListener('timeupdate', this.onTimeUpdate);
      v.removeEventListener('error', this.onError);
    }
    this.video = null;
    this.teardownHls();
  }

  private teardownHls(): void {
    if (!this.hls) return;
    try {
      this.hls.destroy();
    } catch {
      // Already torn down.
    }
    this.hls = null;
  }

  private load(uri: string, wantsHls: boolean): void {
    this.setStatus('loading');
    // Remembered before anything can fail, so re-attaching the element later can restore the stream.
    this.current = { uri, hls: wantsHls };
    const video = this.video;
    if (!video) {
      this.pending = { uri, hls: wantsHls };
      return;
    }
    this.teardownHls();

    // Native HLS first: Safari (and therefore a Mac) plays a playlist itself, and its own decoder handles the audio
    // and subtitle renditions better than a JS one.
    const nativeHls = !!video.canPlayType('application/vnd.apple.mpegurl');
    if (wantsHls && !nativeHls) {
      if (!Hls.isSupported()) {
        this.setStatus('error', 'this browser cannot play HLS');
        return;
      }
      const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
      this.hls = hls;
      this.subtitlesDefaulted = false;
      // English audio, chosen rather than hoped for — the same rule the native player applies in
      // `settleAudioLanguage`. Applied on **two** events, because one is not enough: `MANIFEST_PARSED` can fire before
      // the media is attached and before the audio renditions are selectable, and `AUDIO_TRACKS_UPDATED` is the event
      // that says they are. Hooked to only the first, the playlist played its own `DEFAULT=YES` track — Italian.
      const preferEnglish = () => this.preferEnglishAudio(hls);
      hls.on(Hls.Events.MANIFEST_PARSED, preferEnglish);
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, preferEnglish);
      // Deliberately *not* `readyToPlay` here: a parsed manifest has no seekable range yet, and the screen would
      // spend its one resume seek on an element that cannot take it. The element's own `loadedmetadata` is the honest
      // moment, and that is where `onReady` fires.
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data?.fatal) return;
        // One recovery attempt for a network stall, then say so. Without this a momentary blip ends the film.
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          try {
            hls.startLoad();
            return;
          } catch {
            // Fall through to the error.
          }
        }
        this.setStatus('error', String(data.details ?? 'playback failed'));
      });
      hls.loadSource(uri);
      hls.attachMedia(video);
      return;
    }

    video.src = uri;
    video.load();
  }

  /**
   * Choose English audio, and leave subtitles off.
   *
   * Both defaults came from the playlist rather than from us. Measured on vixsrc's manifest: the audio renditions are
   * `NAME="Italian" DEFAULT=YES` and `NAME="English" DEFAULT=NO`, and — the one that is easy to miss — the subtitle
   * rendition marked `DEFAULT=YES` is **`Italian [Forced]`**. So hls.js starts a film in Italian with Italian
   * subtitles, and the browser's own captions menu is the only language control it exposes, which is why the only
   * option visible was subtitles.
   *
   * Subtitles go *off* rather than to English: the app never forces subtitles on the phone either, and the browser's
   * menu lists English the moment anybody wants it.
   */
  private preferEnglishAudio(hls: Hls): void {
    try {
      const driver = hls as unknown as {
        audioTracks?: { lang?: string; language?: string; name?: string }[];
        audioTrack?: number;
        allSubtitleTracks?: { lang?: string; language?: string; name?: string }[];
        subtitleTrack?: number;
        subtitleDisplay?: boolean;
      };

      // Only once per source: re-asserting this would undo a subtitle the person had just chosen. `allSubtitleTracks`
      // rather than `subtitleTracks` — the latter is private to hls.js, the former is its public list.
      if (!this.subtitlesDefaulted && (driver.allSubtitleTracks?.length ?? 0) > 0) {
        this.subtitlesDefaulted = true;
        driver.subtitleDisplay = false;
        driver.subtitleTrack = -1;
        console.log('[web player] subtitles off (' + (driver.allSubtitleTracks?.length ?? 0) + ' offered)');
      }

      const list = driver.audioTracks ?? [];
      if (list.length < 2) return;
      const isEnglish = (track: { lang?: string; language?: string; name?: string }) =>
        /^(en|eng)([-_]|$)/i.test(String(track.lang ?? track.language ?? '')) ||
        /english/i.test(String(track.name ?? ''));
      const index = list.findIndex(isEnglish);
      if (index >= 0 && driver.audioTrack !== index) {
        driver.audioTrack = index;
        console.log(
          '[web player] audio -> ' + (list[index].name || list[index].lang) + ' (' + list.length + ' tracks)',
        );
      }
    } catch {
      // A manifest with no audio renditions has nothing to choose.
    }
  }

  private setStatus(status: VideoStatus, reason?: string): void {
    if (this.status === status && status !== 'error') return;
    this.status = status;
    this.emit(
      'statusChange',
      reason ? { status, error: { message: reason } } : { status },
    );
  }

  private emit(event: string, payload: Payload): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch {
        // A listener that throws must not stop the others.
      }
    }
  }

  private onReady = (): void => {
    // A seek asked for before the media could take it lands now, before the screen is told the stream is ready — so
    // the first frame is already the right one.
    if (this.queuedSeek != null && this.video) {
      const at = this.queuedSeek;
      this.queuedSeek = null;
      try {
        this.video.currentTime = at;
      } catch {
        // Still not seekable; the next correction will land.
      }
    }
    this.setStatus('readyToPlay');
  };

  private onPlaying = (): void => {
    this.setStatus('readyToPlay');
    this.emit('playingChange', { isPlaying: true });
  };

  private onPause = (): void => {
    this.emit('playingChange', { isPlaying: false });
  };

  private onWaiting = (): void => {
    this.setStatus('loading');
  };

  private onTimeUpdate = (): void => {
    const now = Date.now();
    // The element fires about four times a second; the app asks for one, and the party loop runs at one.
    if (now - this.lastTimeEmit < Math.max(1, this.timeUpdateEventInterval) * 1000) return;
    this.lastTimeEmit = now;
    this.emit('timeUpdate', { currentTime: this.video?.currentTime ?? 0 });
  };

  private onError = (): void => {
    // The element's own diagnosis, translated. Chrome reports almost everything as "Failed to open media", which is
    // true and useless. `MediaError.code` is the part that says whether the network refused it, the codec is
    // unsupported, or the source simply could not be opened — and that distinction is the difference between "try
    // another episode" and "this one will only play on the phone".
    const error = this.video?.error;
    const code = error?.code ?? 0;
    const meaning =
      code === 1
        ? 'the load was cancelled'
        : code === 2
          ? 'the network refused the stream'
          : code === 3
            ? 'this browser cannot decode this video'
            : code === 4
              ? 'the stream could not be opened — it may have expired, been refused by its host, or be a format this browser does not support'
              : error?.message || 'the browser could not play this stream';
    this.setStatus('error', meaning);
  };
}
