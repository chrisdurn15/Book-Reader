# Anna's Archive Search & Download - V2 Implementation Plan

## Core Challenges

1. **Changing Domains**: Anna's Archive rotates mirrors frequently (archive.org, archive.li, archive.se, archive.cc, etc.)
2. **Cloudflare Anti-Bot**: JS challenges, rate limiting, cookie verification
3. **Long Runtime**: Sites intentionally make search responses slow (rate limiting, challenge pages)

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    App Runtime                                │
├─────────────────────────────────────────────────────────────┤
│  MirrorManager       │  Mirror List + Health Checks + Rotation│
│  SearchEngine        │  Multi-strategy Search                  │
│  DownloadManager     │  Download + Resume + Progress           │
│  WebViewHandler      │  Hidden WebView for Cloudflare          │
│  AntiBotModule       │  UA Rotation, Delays, Challenge Handling│
├─────────────────────────────────────────────────────────────┤
│  UI Layer                                                    │
│  SearchScreen        │  Search input + results                 │
│  DownloadScreen      │  Download progress                      │
│  BookDetailScreen    │  Book info + download button            │
└─────────────────────────────────────────────────────────────┘
```

## Phase 1: Mirror Management System

### Mirror List Management
- **Persistent Storage**: Store mirror list in AsyncStorage (survives app restarts)
- **Auto-Update**: Check for mirror updates from a known mirror list URL
- **User Input**: Allow users to add/remove mirrors via UI
- **Priority System**: Main mirrors get priority, mirrors with better response times get boosted

### Health Check Strategy
```typescript
// Multi-step health check
async function checkMirror(mirror: Mirror): Promise<HealthResult> {
  // Step 1: Quick HEAD request
  const headResult = await headRequest(mirror.url);
  
  // Step 2: If HEAD fails, try GET with small body
  if (!headResult.success) {
    const getResult = await getRequest(mirror.url, { maxBody: 1024 });
  }
  
  // Step 3: If GET fails, try with different User-Agent
  if (!getResult.success) {
    const altUaResult = await fetchWithAltUA(mirror.url);
  }
  
  // Step 4: If all else fails, check if it's a known bad mirror
  if (isKnownBad(mirror.url)) {
    return { healthy: false, reason: 'known-bad' };
  }
}
```

### Mirror List Initialization
```typescript
const INITIAL_MIRRORS = [
  { name: 'main', url: 'https://archive.org', priority: 1 },
  { name: 'mirror1', url: 'https://archive.li', priority: 2 },
  { name: 'mirror2', url: 'https://archive.se', priority: 3 },
  { name: 'mirror3', url: 'https://archive.cc', priority: 4 },
  // Add more mirrors as they appear
];
```

## Phase 2: Search Engine - Multi-Strategy Approach

### Strategy 1: Direct Fetch (Fastest)
- Use fetch API directly with anti-bot headers
- Quick fail if Cloudflare challenge detected
- Parse JSON API response if available

### Strategy 2: Hidden WebView (Most Reliable)
- Load challenge page in background WebView
- Wait for challenge to complete
- Extract cookies/cookies from WebView
- Use those cookies for subsequent fetch requests

### Strategy 3: Mirror Rotation (Fallback)
- Try each mirror in priority order
- Skip mirrors that have failed recently
- Exponential backoff between attempts

### Search Flow
```typescript
async function searchBooks(query: string): Promise<SearchResult[]> {
  // 1. Try direct fetch first (fastest)
  const directResult = await tryDirectSearch(query);
  if (directResult.success) return directResult.results;
  
  // 2. Try hidden WebView (most reliable)
  const webViewResult = await tryWebViewSearch(query);
  if (webViewResult.success) return webViewResult.results;
  
  // 3. Try mirror rotation (slowest but most thorough)
  return tryMirrorSearch(query);
}
```

### Cloudflare Challenge Handling
```typescript
// Detect Cloudflare challenge
function isCloudflareChallenge(html: string): boolean {
  return html.includes('challenge') || 
         html.includes('cf-browser') ||
         html.includes('checking your browser');
}

// If challenge detected, use WebView approach
async function handleCloudflareChallenge(url: string): Promise<SearchResult[]> {
  // Load URL in hidden WebView
  const webView = new HiddenWebView({
    url,
    onLoad: () => {
      // WebView loaded, extract cookies
      const cookies = extractCookies();
      // Use cookies for fetch request
      const response = await fetch(url, { cookies });
      // Parse results
    }
  });
  
  // Wait for WebView to complete
  await webView.load();
  
  // Now make the actual request with cookies
  const response = await fetch(url, { cookies });
  return parseResults(response);
}
```

## Phase 3: Download Manager - Robust Implementation

### Download Flow
```typescript
async function downloadBook(url: string, options: DownloadOptions): Promise<DownloadResult> {
  // 1. Check if file already exists
  const existing = await checkFileExists(filePath);
  if (existing) return { success: true, filePath };
  
  // 2. Try direct download
  const result = await tryDirectDownload(url, filePath);
  if (result.success) return result;
  
  // 3. Try with WebView for Cloudflare challenges
  const webViewResult = await tryWebViewDownload(url, filePath);
  if (webViewResult.success) return webViewResult;
  
  // 4. Retry with different mirrors
  return tryMirrorDownloads(url, filePath);
}
```

### Resume Support
```typescript
interface DownloadState {
  filePath: string;
  totalBytes: number;
  downloadedBytes: number;
  startTime: number;
  lastUpdateTime: number;
  lastDownloadedBytes: number;
  speedBytesPerSec: number;
  status: 'downloading' | 'paused' | 'failed';
  error?: string;
}

// Save state periodically
async function saveDownloadState(state: DownloadState): Promise<void> {
  await FileSystem.writeAsStringAsync(stateFilePath, JSON.stringify(state));
}

// Resume from state
async function resumeDownload(): Promise<void> {
  const state = await loadDownloadState();
  if (state.status === 'downloading') {
    // Continue from where we left off
    const response = await fetch(url, {
      headers: { Range: `bytes=${state.downloadedBytes}-` },
    });
    // Continue writing to file
  }
}
```

### Progress Tracking
```typescript
// Update progress every 1 second
setInterval(() => {
  const state = loadDownloadState();
  if (state.status === 'downloading') {
    const now = Date.now();
    const elapsed = now - state.lastUpdateTime;
    const bytesSinceLast = state.downloadedBytes - state.lastDownloadedBytes;
    
    // Calculate speed
    const speed = bytesSinceLast / (elapsed / 1000);
    
    // Calculate ETA
    const remaining = state.totalBytes - state.downloadedBytes;
    const eta = remaining / speed * 1000;
    
    // Update UI
    updateProgress({
      percent: (state.downloadedBytes / state.totalBytes) * 100,
      speed,
      eta,
    });
  }
}, 1000);
```

## Phase 4: Anti-Bot Measures

### User-Agent Rotation
- Maintain pool of 8+ realistic UAs
- Rotate between requests
- Use mobile UAs when on mobile device

### Request Timing
- Random delay between 1-5 seconds before each request
- Exponential backoff on failure: 1s → 2s → 4s → 8s → max(30s)
- Max 3 retries per request

### Cookie Handling
- Accept cookies from Cloudflare
- Store in memory during session
- Rotate cookies if challenge detected

### WebView Approach
- Create invisible WebView component
- Inject JS to handle Cloudflare challenges
- After challenge accepted, use fetch API
- WebView stays in background

## Phase 5: UI/UX

### Search Screen
- Input field with debounce (500ms)
- Search button with loading state
- Results list with book info
- Source toggles (Anna's, LibGen, Z-Library)
- Warning messages for failed sources

### Download Screen
- List of downloading books
- Progress bars
- Speed and ETA display
- Cancel button
- Error messages

### Book Detail Screen
- Book info (title, author, year, format)
- Description
- Download button
- Progress indicator
- Error handling

## Technical Implementation

### File Structure
```
src/
  services/
    annas-archive/
      mirror-manager.ts          # Mirror list, health checks, rotation
      search-engine.ts           # Search API, result parsing
      download-manager.ts        # Download logic, resume support
      anti-bot.ts                # UA rotation, delays, challenge handling
      webview-handler.ts         # Hidden WebView component
  components/
    search-screen.tsx            # Search UI
    download-screen.tsx          # Download UI
    book-detail-screen.tsx       # Book info + download
  hooks/
    useBookSearch.ts             # Search hook with caching
  constants/
    mirrors.ts                   # Initial mirror list
    network.ts                   # User agents, headers
```

### Key Dependencies
- `react-native-webview`: For hidden WebView
- `expo-file-system`: For file operations
- `expo-document-picker`: For file picking (if needed)
- `AsyncStorage`: For persisting mirror list and download state

### Performance Optimizations
1. **Caching**: Cache search results for 5 minutes
2. **Rate Limiting**: Throttle requests per source
3. **Parallel Requests**: Search multiple sources simultaneously
4. **Early Fail**: Quick fail on obvious failures (short response, wrong content type)
5. **Background Processing**: Use WebView for challenging requests

### Error Handling
- Try multiple strategies in order
- Log failures for debugging
- Show user-friendly error messages
- Allow retry with different options

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Cloudflare updates break approach | Keep WebView JS injection updated, monitor for changes |
| Mirror list outdated | Encourage user to add mirrors, check periodically |
| Search results incomplete | Cache results, allow manual refresh |
| Downloads slow | Show progress, allow cancel/resume |
| WebView crashes | Fallback to direct fetch, handle errors gracefully |
| Storage limits | Clear old cache entries, limit cached results |

## Next Steps

1. Implement MirrorManager with AsyncStorage persistence
2. Build HiddenWebView component for Cloudflare handling
3. Create multi-strategy search engine
4. Implement robust download manager with resume
5. Add anti-bot measures (UA rotation, delays, cookies)
6. Build UI components (search, download, book detail)
7. Add caching and rate limiting
8. Test and optimize performance

## Timeline Estimate

- **Phase 1-2 (Mirror + Search)**: 2-3 days
- **Phase 3 (Download)**: 1-2 days
- **Phase 4 (Anti-Bot)**: 1 day
- **Phase 5 (UI)**: 2-3 days
- **Testing & Optimization**: 1-2 days

**Total: ~7-11 days**
