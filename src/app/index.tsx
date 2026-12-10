import { useEffect, useMemo, useRef, useState, memo } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  FlatList,
  Image,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  Linking,
  Platform,
} from 'react-native';
import { getRandomUserAgent } from '../constants/network';
import { Stack } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { LIBGEN_MIRRORS, ANNA_MIRRORS, ZLIBRARY_MIRRORS, MirrorEntry } from '../constants/mirrors';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  topRow: { height: 40, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 12 },
  menuButton: { width: 26, height: 26, justifyContent: 'center', gap: 5 },
  menuLine: { height: 2.5, borderRadius: 2, width: 24 },
  topTitle: { flex: 1, fontSize: 13, textAlign: 'center' },
  topCounter: { minWidth: 56, fontSize: 13, textAlign: 'right' },
  hiddenWrap: { position: 'absolute', top: 0, left: 0, width: 50, height: 50, opacity: 0, overflow: 'hidden' },
  viewerFull: { flex: 1 },
  hiddenWeb: { width: 50, height: 50 },
  webFull: { flex: 1, backgroundColor: 'transparent' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  hint: { fontSize: 16, textAlign: 'center', lineHeight: 22 },
  list: { flex: 1 },
  page: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 90, width: '100%', maxWidth: 680, alignSelf: 'center' },
  title: { fontSize: 28, fontWeight: '700', lineHeight: 34, marginBottom: 20 },
  note: { fontSize: 14, lineHeight: 20, marginBottom: 20 },
  toc: { marginBottom: 36 },
  tocHeading: { fontSize: 22, fontWeight: '700', marginBottom: 8 },
  tocRow: { paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth },
  pb: { flexDirection: 'row', alignItems: 'center' },
  pbLine: { flex: 1, height: StyleSheet.hairlineWidth },
  pbText: { fontSize: 13, marginHorizontal: 12 },
  cell: { flex: 1 },
  cellScroll: { flex: 1 },
  cellLabel: { textAlign: 'center', fontSize: 13, paddingVertical: 8 },
  progressTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 },
  progressFill: { height: 3 },
  drawer: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  drawerContent: { padding: 20, paddingBottom: 60 },
  drawerTitle: { fontSize: 22, fontWeight: '700', lineHeight: 28, marginBottom: 14 },
  openButton: { alignItems: 'center', paddingVertical: 13, borderRadius: 12, marginBottom: 6 },
  sectionLabel: { fontSize: 12, fontWeight: '700', letterSpacing: 1, marginTop: 24, marginBottom: 10 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 },
  smallNote: { fontSize: 13, lineHeight: 18, marginTop: 8 },
  panel: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  panelHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 12 },
  panelBack: { fontSize: 16, fontWeight: '600' },
  panelTitle: { fontSize: 18, fontWeight: '700' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, marginBottom: 10 },
  input: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 16 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, marginBottom: 12 },
  cardTop: { flexDirection: 'row', gap: 12 },
  cover: { width: 64, height: 92, borderRadius: 4 },
  preview: { marginTop: 10 },
  cardButtons: { flexDirection: 'row', gap: 10, marginTop: 12 },
  smallBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, borderWidth: 1 },
});

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';

const VIEWER_HTML = String.raw`<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, user-scalable=yes">
<style>
html, body { margin: 0; padding: 0; }
#viewer { display: none; padding: 8px 0 48px; }
.row { display: flex; justify-content: center; gap: 6px; margin: 0 0 6px; }
.pg { position: relative; flex: 0 0 auto; background: var(--pbg, #fff); box-shadow: 0 0 0 1px rgba(128,128,128,.25); overflow: hidden; }
.pg canvas { display: block; width: 100%; height: 100%; filter: var(--pf, none); }
.ov { position: absolute; left: 0; top: 0; right: 0; bottom: 0; }
.lk { position: absolute; border-radius: 3px; touch-action: manipulation; -webkit-tap-highlight-color: rgba(90,130,255,.35); }
.lk:active { background: rgba(90,130,255,.22); }
</style></head><body><div id="viewer"></div>
<script src="${PDFJS}pdf.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"></script>
<script>
pdfjsLib.GlobalWorkerOptions.workerSrc = '${PDFJS}pdf.worker.min.js';
function post(o) { window.ReactNativeWebView.postMessage(JSON.stringify(o)); }
function r1(n) { return Math.round(n * 10) / 10; }

var pdfDoc = null, numPages = 0;

var fontCache = {}, fontTries = {};
async function styleOf(page, name) {
  if (fontCache[name] !== undefined) return;
  var bits = 0, resolved = false;
  try {
    if (!page.commonObjs.has(name)) { await page.getOperatorList(); }
    if (page.commonObjs.has(name)) {
      var f = page.commonObjs.get(name);
      var nm = String((f && (f.name || f.fallbackName)) || '');
      if ((f && f.bold) || /bold|black|heavy|semibold|demibold/i.test(nm)) bits |= 1;
      if ((f && f.italic) || /italic|oblique/i.test(nm)) bits |= 2;
      resolved = true;
    }
  } catch (e) {}
  fontTries[name] = (fontTries[name] || 0) + 1;
  if (resolved || fontTries[name] >= 3) fontCache[name] = bits;
}

async function getOutline(pdf) {
  var out = [];
  try {
    var outline = await pdf.getOutline();
    if (!outline) return out;
    var walk = async function (items, level) {
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var pageIndex = null;
        try {
          var dest = it.dest;
          if (typeof dest === 'string') dest = await pdf.getDestination(dest);
          if (dest && dest.length) {
            pageIndex = typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0];
          }
        } catch (e) {}
        if (pageIndex !== null && it.title) {
          out.push({ title: String(it.title), page: pageIndex + 1, level: level });
        }
        if (it.items && it.items.length && level < 1) await walk(it.items, level + 1);
      }
    };
    await walk(outline, 0);
  } catch (e) {}
  return out;
}

async function extract(b64) {
  try {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    bin = null;
    var pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
    pdfDoc = pdf; numPages = pdf.numPages;
    post({ type: 'outline', items: await getOutline(pdf), total: numPages });
    for (var p = 1; p <= numPages; p++) {
      var page = await pdf.getPage(p);
      var content = await page.getTextContent();
      var names = {};
      content.items.forEach(function (it) { if (it.fontName) names[it.fontName] = 1; });
      for (var nm in names) { await styleOf(page, nm); }
      var items = [];
      content.items.forEach(function (it) {
        if (!it.str) return;
        items.push([it.str, r1(it.transform[4]), r1(it.transform[5]), r1(it.width), r1(it.height || 10), fontCache[it.fontName] || 0]);
      });
      post({ type: 'page', page: p, total: numPages, items: items });
      page.cleanup();
    }
    post({ type: 'done' });
  } catch (e) { post({ type: 'error', message: String(e) }); }
}

async function loadDoc(b64) {
  try {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    bin = null;
    var pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
    pdfDoc = pdf; numPages = pdf.numPages;
    post({ type: 'docReady' });
  } catch (e) { post({ type: 'error', message: String(e) }); }
}

function joinPath(dir, rel) {
  var parts = (dir + rel).split('/'), out = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}
function unesc(p) { try { return decodeURIComponent(p); } catch (e) { return p; } }
function dirOf(p) { var i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i + 1); }
function localName(n) { return String(n.tagName || n.nodeName || '').toLowerCase().replace(/^.*:/, ''); }
function attrOf(n, name) { var v = n.getAttribute ? n.getAttribute(name) : null; return v === null || v === undefined ? '' : v; }
var EP_BLOCK = {p:1,div:1,li:1,blockquote:1,h1:1,h2:1,h3:1,h4:1,h5:1,h6:1,pre:1,tr:1,td:1,th:1,section:1,article:1,aside:1,header:1,footer:1,figure:1,figcaption:1,ul:1,ol:1,dl:1,dt:1,dd:1,table:1,caption:1,address:1,body:1};
var EP_SKIP = {script:1,style:1,head:1,svg:1,img:1,image:1,audio:1,video:1,object:1,iframe:1,canvas:1,math:1,nav:1,title:1};

function styleBits(n, tag) {
  var b = 0;
  if (tag === 'b' || tag === 'strong') b |= 1;
  if (tag === 'i' || tag === 'em' || tag === 'cite' || tag === 'dfn') b |= 2;
  var st = attrOf(n, 'style'), cl = attrOf(n, 'class');
  if (st) {
    if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(st)) b |= 1;
    if (/font-style\s*:\s*(italic|oblique)/i.test(st)) b |= 2;
  }
  if (cl) {
    if (/(^|[\s_-])(bold|strong|b)($|[\s_-])/i.test(cl)) b |= 1;
    if (/(^|[\s_-])(italic|ital|em|emphasis|i)($|[\s_-])/i.test(cl)) b |= 2;
  }
  return b;
}

function epubChunk(doc) {
  var blocks = [], ids = {}, cur = null, anchors = [];

  function finish(b) {
    var runs = [];
    for (var i = 0; i < b.r.length; i++) {
      var last = runs[runs.length - 1];
      if (last && last[1] === b.r[i][1]) last[0] += b.r[i][0]; else runs.push([b.r[i][0], b.r[i][1]]);
    }
    var prevSpace = true;
    for (var j = 0; j < runs.length; j++) {
      var t = runs[j][0], s = '';
      for (var c = 0; c < t.length; c++) {
        var ch = t.charAt(c);
        if (ch === '\n') { if (s.slice(-1) === ' ') s = s.slice(0, -1); s += '\n'; prevSpace = true; }
        else if (/\s/.test(ch)) { if (!prevSpace) { s += ' '; prevSpace = true; } }
        else { s += ch; prevSpace = false; }
      }
      runs[j][0] = s;
    }
    while (runs.length && !runs[0][0].replace(/^\n+/, '')) runs.shift();
    if (runs.length) runs[0][0] = runs[0][0].replace(/^\n+/, '');
    while (runs.length) {
      var lr = runs[runs.length - 1];
      lr[0] = lr[0].replace(/[ \n]+$/, '');
      if (lr[0]) break;
      runs.pop();
    }
    if (!runs.length) { anchors = anchors.concat(b.ids || []); return; }
    var prev = blocks[blocks.length - 1];
    var idx;
    if (b.k === 'h' && prev && prev.k === 'h') {
      prev.r.push(['\n', 0]);
      prev.r = prev.r.concat(runs);
      idx = blocks.length - 1;
    } else {
      blocks.push({ k: b.k, r: runs, q: b.q ? 1 : 0 });
      idx = blocks.length - 1;
    }
    var mine = b.ids || [];
    for (var y = 0; y < mine.length; y++) ids[mine[y]] = idx;
  }
  function flush() { if (cur) { var b = cur; cur = null; finish(b); } }
  function start(k, q) { flush(); cur = { k: k, r: [], q: q, ids: anchors }; anchors = []; }
  function addText(t, st, ctx) {
    var s = t.replace(/\s+/g, ' ');
    if (!s || (s === ' ' && !cur)) return;
    if (!cur) start(ctx.small ? 's' : 'p', ctx.q);
    cur.r.push([s, st]);
  }
  function walk(n, st, ctx) {
    if (n.nodeType === 3) { addText(n.nodeValue || '', st, ctx); return; }
    if (n.nodeType !== 1) return;
    var tag = localName(n);
    if (EP_SKIP[tag]) return;
    var block = !!EP_BLOCK[tag];
    if (block) flush();
    var id = attrOf(n, 'id');
    if (id) { if (cur) cur.ids.push(id); else anchors.push(id); }
    if (tag === 'br') { if (cur) cur.r.push(['\n', 0]); return; }
    if (tag === 'hr') { start('p', 0); cur.r.push(['* * *', 0]); flush(); return; }
    var st2 = st | styleBits(n, tag);
    var c2 = ctx;
    var cl = attrOf(n, 'class');
    var isQuote = tag === 'blockquote';
    var isSmall = tag === 'small' || (cl && /epigraph|inscription|dedication/i.test(cl));
    if (isQuote || isSmall) c2 = { q: ctx.q || isQuote, small: ctx.small || !!isSmall };
    if (block) {
      var k = 'p';
      if (tag === 'h1' || tag === 'h2' || tag === 'h3') k = 'h';
      else if (tag === 'h4' || tag === 'h5' || tag === 'h6') st2 |= 1;
      if (c2.small && k === 'p') k = 's';
      start(k, c2.q);
      for (var a = n.firstChild; a; a = a.nextSibling) walk(a, st2, c2);
      flush();
      return;
    }
    for (var b2 = n.firstChild; b2; b2 = b2.nextSibling) walk(b2, st2, c2);
  }

  var body = doc.getElementsByTagName('body')[0] || doc.documentElement;
  if (body) walk(body, 0, { q: 0, small: false });
  flush();
  for (var z = 0; z < anchors.length; z++) ids[anchors[z]] = Math.max(0, blocks.length - 1);
  return { blocks: blocks, ids: ids };
}

async function extractEpub(b64) {
  try {
    pdfDoc = null; numPages = 0;
    try { hideViewer(); } catch (e) {}
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    bin = null;
    var zip = await JSZip.loadAsync(bytes);
    var zread = async function (path) {
      var f = zip.file(path) || zip.file(unesc(path));
      return f ? await f.async('string') : null;
    };
    var parse = function (text) {
      var d = new DOMParser().parseFromString(text, 'application/xhtml+xml');
      if (d.getElementsByTagName('parsererror').length) d = new DOMParser().parseFromString(text, 'text/html');
      return d;
    };
    var container = await zread('META-INF/container.xml');
    if (!container) throw new Error('This does not look like an EPUB file.');
    var cdoc = new DOMParser().parseFromString(container, 'application/xml');
    var rf = cdoc.getElementsByTagName('rootfile')[0];
    var opfPath = rf ? attrOf(rf, 'full-path') : '';
    var opfText = opfPath ? await zread(opfPath) : null;
    if (!opfText) throw new Error("The book's contents file is missing.");
    var odoc = new DOMParser().parseFromString(opfText, 'application/xml');
    var base = dirOf(opfPath);
    var manifest = {};
    var mi = odoc.getElementsByTagName('item');
    for (var m = 0; m < mi.length; m++) {
      manifest[attrOf(mi[m], 'id')] = { href: attrOf(mi[m], 'href'), type: attrOf(mi[m], 'media-type'), props: attrOf(mi[m], 'properties') };
    }
    var spine = [];
    var sr = odoc.getElementsByTagName('itemref');
    for (var s = 0; s < sr.length; s++) {
      var it = manifest[attrOf(sr[s], 'idref')];
      if (it) spine.push({ path: joinPath(base, unesc(it.href)), props: it.props });
    }
    var spineEl = odoc.getElementsByTagName('spine')[0];
    var ncxId = spineEl ? attrOf(spineEl, 'toc') : '';
    post({ type: 'epubStart', total: spine.length });

    for (var k = 0; k < spine.length; k++) {
      if ((' ' + spine[k].props + ' ').indexOf(' nav ') >= 0) continue;
      var html = await zread(spine[k].path);
      if (!html) continue;
      var chunk = epubChunk(parse(html));
      post({ type: 'epubChunk', file: k, total: spine.length, blocks: chunk.blocks, ids: chunk.ids });
    }

    var toc = [];
    var pathIndex = {};
    spine.forEach(function (x, idx) { pathIndex[x.path] = idx; });
    var addToc = function (title, href, level, from) {
      if (!title || !href) return;
      var parts = href.split('#');
      var f = pathIndex[joinPath(from, unesc(parts[0]))];
      if (f === undefined) return;
      toc.push({ title: title, file: f, frag: parts[1] ? unesc(parts[1]) : '', level: level });
    };
    var navItem = null;
    for (var q in manifest) if ((' ' + manifest[q].props + ' ').indexOf(' nav ') >= 0) navItem = manifest[q];
    if (navItem) {
      var npath = joinPath(base, unesc(navItem.href));
      var ntext = await zread(npath);
      if (ntext) {
        var ndoc = parse(ntext);
        var navs = ndoc.getElementsByTagName('nav'), tn = null;
        for (var a = 0; a < navs.length; a++) {
          var ty = attrOf(navs[a], 'epub:type') || attrOf(navs[a], 'type');
          if (ty.indexOf('toc') >= 0) { tn = navs[a]; break; }
        }
        if (!tn && navs.length) tn = navs[0];
        var walkNav = function (ol, level) {
          for (var c = ol.firstChild; c; c = c.nextSibling) {
            if (c.nodeType !== 1 || localName(c) !== 'li') continue;
            var link = null, sub = null;
            for (var d = c.firstChild; d; d = d.nextSibling) {
              if (d.nodeType !== 1) continue;
              var ln = localName(d);
              if (ln === 'a' && !link) link = d;
              if (ln === 'ol' || ln === 'ul') sub = d;
            }
            if (link) addToc((link.textContent || '').replace(/\s+/g, ' ').trim(), attrOf(link, 'href'), level, dirOf(npath));
            if (sub && level < 2) walkNav(sub, level + 1);
          }
        };
        if (tn) {
          for (var e = tn.firstChild; e; e = e.nextSibling) {
            if (e.nodeType === 1 && (localName(e) === 'ol' || localName(e) === 'ul')) { walkNav(e, 0); break; }
          }
        }
      }
    }
    if (toc.length === 0) {
      var ncxItem = ncxId ? manifest[ncxId] : null;
      if (!ncxItem) for (var q2 in manifest) if (/dtbncx/.test(manifest[q2].type)) ncxItem = manifest[q2];
      if (ncxItem) {
        var xpath = joinPath(base, unesc(ncxItem.href));
        var xtext = await zread(xpath);
        if (xtext) {
          var xdoc = new DOMParser().parseFromString(xtext, 'application/xml');
          var navMap = xdoc.getElementsByTagName('navMap')[0];
          var walkNcx = function (parent, level) {
            for (var c = parent.firstChild; c; c = c.nextSibling) {
              if (c.nodeType !== 1 || localName(c) !== 'navpoint') continue;
              var lab = '', src = '';
              for (var d = c.firstChild; d; d = d.nextSibling) {
                if (d.nodeType !== 1) continue;
                var ln = localName(d);
                if (ln === 'navlabel') lab = (d.textContent || '').replace(/\s+/g, ' ').trim();
                else if (ln === 'content') src = attrOf(d, 'src');
              }
              addToc(lab, src, level, dirOf(xpath));
              if (level < 2) walkNcx(c, level + 1);
            }
          };
          if (navMap) walkNcx(navMap, 0);
        }
      }
    }
    post({ type: 'epubToc', items: toc });
    post({ type: 'epubDone' });
  } catch (e) { post({ type: 'error', message: String(e) }); }
}

var viewerOn = false, perRow = 1, pageEls = [], tokens = {}, tokenCounter = 0, buildId = 0;
var cssW = 0, aspect = 1.4142, io = null, lastPage = 0, resizeTimer = null, scrollTimer = null;
var curTheme = { bg: '#fff', pageBg: '#fff', filter: 'none' };

var linkMap = {};

async function destPage(dest) {
  try {
    var d = dest;
    if (typeof d === 'string') d = await pdfDoc.getDestination(d);
    if (!d || !d.length) return null;
    return typeof d[0] === 'object' ? await pdfDoc.getPageIndex(d[0]) : d[0];
  } catch (e) { return null; }
}

async function addLinks(page, el, i, vp1, tok) {
  var vpc = page.getViewport({ scale: cssW / vp1.width });
  var boxes = [];
  try {
    var anns = await page.getAnnotations();
    for (var k = 0; k < anns.length; k++) {
      var a = anns[k];
      if (a.subtype !== 'Link' || !a.dest || !a.rect) continue;
      var to = await destPage(a.dest);
      if (to === null || to === undefined) continue;
      var r = vpc.convertToViewportRectangle(a.rect);
      boxes.push({ l: Math.min(r[0], r[2]), t: Math.min(r[1], r[3]), w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]), to: to });
    }
  } catch (e) {}
  if (!boxes.length && linkMap[i]) {
    linkMap[i].forEach(function (L) {
      var p0 = vpc.convertToViewportPoint(L.x0, L.y + L.h);
      var p1 = vpc.convertToViewportPoint(L.x1, L.y - L.h * 0.4);
      boxes.push({ l: Math.min(p0[0], p1[0]) - 3, t: Math.min(p0[1], p1[1]), w: Math.abs(p1[0] - p0[0]) + 6, h: Math.abs(p1[1] - p0[1]), to: L.to });
    });
  }
  if (tokens[i] !== tok || !boxes.length) return;
  var ov = document.createElement('div');
  ov.className = 'ov';
  boxes.forEach(function (b) {
    var d = document.createElement('div');
    d.className = 'lk';
    d.style.cssText = 'left:' + b.l + 'px;top:' + b.t + 'px;width:' + b.w + 'px;height:' + b.h + 'px';
    d.addEventListener('click', function () { gotoPage(b.to); });
    ov.appendChild(d);
  });
  el.appendChild(ov);
}

function applyTheme(t) {
  curTheme = t;
  document.documentElement.style.background = t.bg;
  document.body.style.background = t.bg;
  var v = document.getElementById('viewer');
  v.style.setProperty('--pbg', t.pageBg);
  v.style.setProperty('--pf', t.filter);
}

function releasePage(i) {
  tokens[i] = 0;
  var el = pageEls[i];
  if (!el) return;
  var c = el.querySelector('canvas');
  if (c) { c.width = 0; c.height = 0; el.removeChild(c); }
  var ov = el.querySelector('.ov');
  if (ov) el.removeChild(ov);
}

async function renderPage(i) {
  if (!viewerOn || !pdfDoc) return;
  if (tokens[i]) return;
  var tok = ++tokenCounter;
  tokens[i] = tok;
  try {
    var page = await pdfDoc.getPage(i + 1);
    if (tokens[i] !== tok) return;
    var vp1 = page.getViewport({ scale: 1 });
    var ratio = Math.min(window.devicePixelRatio || 1, 2) * 1.5;
    var vp = page.getViewport({ scale: (cssW / vp1.width) * ratio });
    var c = document.createElement('canvas');
    c.width = Math.floor(vp.width);
    c.height = Math.floor(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    if (tokens[i] !== tok) { c.width = 0; c.height = 0; return; }
    var el = pageEls[i];
    el.style.height = Math.round(cssW * vp1.height / vp1.width) + 'px';
    el.appendChild(c);
    addLinks(page, el, i, vp1, tok);
  } catch (e) { if (tokens[i] === tok) tokens[i] = 0; }
}

function onIntersect(entries) {
  entries.forEach(function (e) {
    var i = parseInt(e.target.getAttribute('data-i'), 10);
    if (e.isIntersecting) renderPage(i); else releasePage(i);
  });
}

function gotoPage(i) {
  i = Math.max(0, Math.min(numPages - 1, i));
  var rowStart = i - (i % perRow);
  var el = pageEls[rowStart];
  if (!el) return;
  var top = el.getBoundingClientRect().top + window.pageYOffset;
  window.scrollTo(0, Math.max(0, top - 6));
  lastPage = rowStart;
  post({ type: 'origPage', page: rowStart });
}

async function showViewer(opts) {
  if (!pdfDoc || !numPages) return;
  var my = ++buildId;
  viewerOn = true;
  perRow = opts.perRow;
  linkMap = {};
  (opts.links || []).forEach(function (L) { (linkMap[L.p] = linkMap[L.p] || []).push(L); });
  applyTheme(opts.theme);
  var v = document.getElementById('viewer');
  if (io) { io.disconnect(); io = null; }
  for (var k in tokens) releasePage(k);
  tokens = {};
  v.innerHTML = '';
  v.style.display = 'block';
  var first = await pdfDoc.getPage(1);
  if (my !== buildId) return;
  var vp = first.getViewport({ scale: 1 });
  aspect = vp.height / vp.width;
  var vw = document.documentElement.clientWidth;
  var gap = 6, side = 8;
  cssW = Math.floor((vw - side * 2 - gap * (perRow - 1)) / perRow);
  pageEls = [];
  var row = null;
  for (var i = 0; i < numPages; i++) {
    if (i % perRow === 0) { row = document.createElement('div'); row.className = 'row'; v.appendChild(row); }
    var el = document.createElement('div');
    el.className = 'pg';
    el.style.width = cssW + 'px';
    el.style.height = Math.round(cssW * aspect) + 'px';
    el.setAttribute('data-i', i);
    row.appendChild(el);
    pageEls.push(el);
  }
  io = new IntersectionObserver(onIntersect, { rootMargin: '1500px 0px 1500px 0px' });
  pageEls.forEach(function (e) { io.observe(e); });
  gotoPage(opts.page || 0);
}

function hideViewer() {
  viewerOn = false;
  buildId++;
  if (io) { io.disconnect(); io = null; }
  for (var k in tokens) releasePage(k);
  tokens = {};
  var v = document.getElementById('viewer');
  v.innerHTML = '';
  v.style.display = 'none';
  pageEls = [];
}

function reportPage() {
  var mid = window.innerHeight * 0.3;
  for (var i = 0; i < pageEls.length; i += perRow) {
    if (pageEls[i].getBoundingClientRect().bottom > mid) { lastPage = i; post({ type: 'origPage', page: i }); return; }
  }
}
window.addEventListener('scroll', function () {
  if (!viewerOn || scrollTimer) return;
  scrollTimer = setTimeout(function () { scrollTimer = null; reportPage(); }, 200);
}, { passive: true });
window.addEventListener('resize', function () {
  if (!viewerOn) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(function () { showViewer({ perRow: perRow, theme: curTheme, page: lastPage }); }, 300);
});
</script></body></html>`;
// BEGIN_LOGIC
type Run = { t: string; b: boolean; i: boolean; big?: boolean };
type RawItem = [string, number, number, number, number, number];
type PageLine = [string, number, number, number, number, Run[]];
type OutlineItem = { title: string; page: number; level: number };
type RawBlock = { text: string; kind: 'p' | 'h' | 's'; runs?: Run[]; scale?: number; ind?: boolean };
type Block = {
  text: string;
  kind: 'p' | 'h' | 's' | 'pb';
  page: number;
  runs?: Run[];
  scale?: number;
  ind?: boolean;
};
type BookPage = { label: string; blocks: Block[] };
type TocItem = {
  title: string;
  level: number;
  target: number | null;
  src: number | null;
  isLabel: boolean;
  boxes?: Box[];
};
type Book = {
  kind: 'pdf' | 'epub';
  pages: BookPage[];
  flat: Block[];
  flatStart: number[];
  srcOf: number[];
  pageOfSrc: number[];
  toc: TocItem[];
  links: Link[];
  note: string | null;
};
type Box = { p: number; x0: number; x1: number; y: number; h: number };
type Link = Box & { to: number };
type RawEntry = {
  title: string;
  printed: string | null;
  x: number;
  label: boolean;
  level: number;
  boxes: Box[];
};

const SENTENCE_END = /[.!?:"”’')\]]$/;

function cleanTitle(fileName: string): string {
  const original = fileName.replace(/\.(pdf|epub)$/i, '');
  let t = original;
  t = t.replace(/[\s_\-–—(\[]*ocean\s*of\s*pdf(?:\s*\.\s*com)?[\s_\-–—)\]]*/gi, ' ');
  t = t.replace(/_-_/g, ' - ');
  t = t.replace(/_\s+/g, ': ');
  t = t.replace(/_/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  t = t.replace(/^[\s\-–—:]+|[\s\-–—:]+$/g, '');
  return t || original;
}

function median(a: number[]): number {
  if (!a.length) return 0;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

function percentile(a: number[], p: number): number {
  if (!a.length) return 0;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.floor((s.length - 1) * p)];
}

function normText(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function isPageNumberLine(text: string): boolean {
  const t = text.trim();
  return /^\d{1,4}$/.test(t) || /^[ivxl]{1,6}$/.test(t);
}

const runsText = (rs: Run[]): string => rs.map((r) => r.t).join('');

function mergeRuns(rs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of rs) {
    if (!r.t) continue;
    const last = out[out.length - 1];
    if (last && last.b === r.b && last.i === r.i && !!last.big === !!r.big) last.t += r.t;
    else out.push({ t: r.t, b: r.b, i: r.i, big: r.big });
  }
  return out;
}

function trimRuns(rs: Run[]): Run[] {
  const out = rs.map((r) => ({ ...r }));
  while (out.length && !out[0].t.replace(/^\s+/, '')) out.shift();
  if (out.length) out[0].t = out[0].t.replace(/^\s+/, '');
  while (out.length && !out[out.length - 1].t.replace(/\s+$/, '')) out.pop();
  if (out.length) out[out.length - 1].t = out[out.length - 1].t.replace(/\s+$/, '');
  return out;
}

function cleanRuns(rs: Run[]): Run[] {
  const out = mergeRuns(rs.map((r) => ({ ...r, t: r.t.replace(/\t/g, ' ') })));
  let prevSpace = true;
  for (const r of out) {
    let s = '';
    for (const ch of r.t) {
      if (/\s/.test(ch)) {
        if (!prevSpace) s += ' ';
        prevSpace = true;
      } else {
        s += ch;
        prevSpace = false;
      }
    }
    r.t = s;
  }
  return trimRuns(mergeRuns(out));
}

function joinRuns(a: Run[], b: Run[]): Run[] {
  if (!a.length) return b.map((r) => ({ ...r }));
  if (!b.length) return a;
  const out = a.map((r) => ({ ...r }));
  const last = out[out.length - 1];
  let sep = ' ';
  if (/[a-z]-$/.test(last.t)) {
    last.t = last.t.slice(0, -1);
    sep = '';
  }
  last.t += sep;
  return mergeRuns([...out, ...b.map((r) => ({ ...r }))]);
}

function sliceRuns(rs: Run[], start: number, end: number): Run[] {
  const out: Run[] = [];
  let pos = 0;
  for (const r of rs) {
    const s = Math.max(start, pos);
    const e = Math.min(end, pos + r.t.length);
    if (e > s) out.push({ t: r.t.slice(s - pos, e - pos), b: r.b, i: r.i, big: r.big });
    pos += r.t.length;
  }
  return out;
}

function splitRuns(rs: Run[], max = 1200): Run[][] {
  const out: Run[][] = [];
  let rest = rs;
  while (runsText(rest).length > max) {
    const text = runsText(rest);
    let cut = text.lastIndexOf('. ', max);
    if (cut < max * 0.5) cut = text.lastIndexOf(' ', max);
    if (cut <= 0) cut = max;
    out.push(trimRuns(sliceRuns(rest, 0, cut + 1)));
    rest = trimRuns(sliceRuns(rest, cut + 1, text.length));
  }
  if (rest.length) out.push(rest);
  return out;
}

const A_WORDS = new Set([
  'after', 'about', 'again', 'against', 'also', 'although', 'always', 'among', 'and', 'another',
  'any', 'anyone', 'anything', 'are', 'around', 'as', 'at', 'away', 'all', 'almost', 'already',
  'am', 'an', 'across', 'afraid', 'along', 'able', 'above', 'ago', 'ahead', 'alone', 'amid',
]);
const I_WORDS = new Set([
  'it', 'in', 'if', 'is', 'into', 'its', 'itself', 'indeed', 'instead', 'inside', 'imagine',
]);

function dropCapGap(letter: string, rest: string): string {
  const L = letter.toUpperCase();
  if (L !== 'A' && L !== 'I') return '';
  if (/^[’']/.test(rest)) return '';
  const word = (rest.match(/^[A-Za-z]+/) ?? [''])[0];
  if (word === '') return '';
  const combined = (L + word).toLowerCase();
  return (L === 'A' ? A_WORDS : I_WORDS).has(combined) ? '' : ' ';
}

function groupItems(items: RawItem[]): PageLine[] {
  type Cur = { runs: Run[]; y: number; x: number; end: number; size: number; bestLen: number };
  const out: PageLine[] = [];
  let cur: Cur | null = null;
  const addRun = (runs: Run[], t: string, style: number) => {
    const b = (style & 1) !== 0;
    const i = (style & 2) !== 0;
    const last = runs[runs.length - 1];
    if (last && last.b === b && last.i === i) last.t += t;
    else runs.push({ t, b, i });
  };
  const finish = () => {
    if (cur) out.push([runsText(cur.runs), cur.y, cur.x, cur.size, cur.end, cur.runs]);
    cur = null;
  };
  for (const [str, x, y, w, h, style] of items) {
    if (!str) continue;
    const len = str.trim().length;
    if (cur && Math.abs(y - cur.y) < 2) {
      const gap = x - cur.end;
      const lastRun = cur.runs[cur.runs.length - 1];
      const lastCh = lastRun ? lastRun.t.slice(-1) : '';
      let sep = '';
      if (gap > h * 2) sep = '\t';
      else if (gap > h * 0.15 && lastCh !== ' ' && str.charAt(0) !== ' ') sep = ' ';
      if (sep && lastRun) lastRun.t += sep;
      addRun(cur.runs, str, style);
      cur.end = x + w;
      if (len > cur.bestLen) {
        cur.bestLen = len;
        cur.size = h;
      }
    } else {
      finish();
      cur = { runs: [], y, x, end: x + w, size: len ? h : 0, bestLen: len };
      addRun(cur.runs, str, style);
    }
  }
  finish();
  return out;
}

function linesFromItems(items: RawItem[]): PageLine[] {
  const typical = median(
    items.filter((it) => it[0].trim().length >= 3 && it[4] > 0).map((it) => it[4])
  );
  type Cap = { ch: string; x: number; y: number; w: number; h: number };
  const caps: Cap[] = [];
  const rest: RawItem[] = [];
  for (const it of items) {
    const t = it[0].trim();
    if (typical > 0 && /^[A-Za-z]$/.test(t) && it[4] >= typical * 1.8) {
      caps.push({ ch: t, x: it[1], y: it[2], w: it[3], h: it[4] });
    } else rest.push(it);
  }
  const lines = groupItems(rest);

  for (const c of caps) {
    let first: PageLine | null = null;
    for (const l of lines) {
      if (l[2] < c.x + c.w * 0.5) continue;
      if (l[3] > typical * 1.3) continue;
      const dy = l[1] - c.y;
      if (dy < c.h * 0.15 || dy > c.h * 0.95) continue;
      if (!first || l[1] > first[1]) first = l;
    }
    if (!first) {
      lines.unshift([c.ch, c.y, c.x, c.h, c.x + c.w, [{ t: c.ch, b: false, i: false }]]);
      continue;
    }
    const gap = dropCapGap(c.ch, first[0]);
    first[0] = c.ch + gap + first[0];
    first[5] = mergeRuns([
      { t: c.ch, b: true, i: false, big: true },
      ...(gap ? [{ t: gap, b: false, i: false }] : []),
      ...first[5],
    ]);
    for (const l of lines) {
      if (l === first) continue;
      if (l[2] >= c.x + c.w * 0.5 && l[1] < first[1] - 0.5 && l[1] >= c.y - c.h * 0.2 && l[3] <= typical * 1.3) {
        l[2] = Math.round(c.x);
      }
    }
  }
  return lines;
}

function printedNumber(lines: PageLine[]): number | null {
  const ls = lines.filter((l) => l[0].trim().length > 0);
  if (!ls.length) return null;
  const grab = (text: string): number | null => {
    const t = text.trim();
    let m = t.match(/^(\d{1,4})$/);
    if (!m && t.length <= 90) m = t.match(/^(\d{1,4})\t/);
    if (!m && t.length <= 90) m = t.match(/\t(\d{1,4})$/);
    return m ? parseInt(m[1], 10) : null;
  };
  return grab(ls[ls.length - 1][0]) ?? grab(ls[0][0]);
}

function cleanLines(lines: PageLine[]): PageLine[] {
  const out = lines.filter((l) => l[0].trim().length > 0);
  if (out.length && isPageNumberLine(out[out.length - 1][0])) out.pop();
  if (out.length && isPageNumberLine(out[0][0])) out.shift();
  return out;
}

function stripRunningLines(
  pages: PageLine[][],
  from: number,
  skip: Set<number>,
  bodySize: number
): PageLine[][] {
  const keyOf = (l: PageLine) => normText(l[0].replace(/\d+/g, ''));
  const edges = (len: number) =>
    new Set([0, 1, len - 2, len - 1].filter((i) => i >= 0 && i < len));
  const counts = new Map<string, number>();
  let bodyPages = 0;
  for (let i = from; i < pages.length; i++) {
    if (skip.has(i)) continue;
    bodyPages++;
    const seen = new Set<string>();
    edges(pages[i].length).forEach((j) => {
      const k = keyOf(pages[i][j]);
      if (k.length >= 5) seen.add(k);
    });
    seen.forEach((k) => counts.set(k, (counts.get(k) ?? 0) + 1));
  }
  const bad = (k: string) => {
    const c = counts.get(k) ?? 0;
    return k.length >= 12 ? c >= 4 : k.length >= 5 && c >= Math.max(10, bodyPages * 0.2);
  };
  return pages.map((ls, i) => {
    if (i < from || skip.has(i)) return ls;
    const e = edges(ls.length);
    return ls.filter((l, j) => {
      const isBig = bodySize > 0 && l[3] >= bodySize * 1.25;
      return isBig || !(e.has(j) && bad(keyOf(l)));
    });
  });
}

function buildBlocks(lines: PageLine[], bodySize: number): RawBlock[] {
  const isHead = (l: PageLine) =>
    bodySize > 0 && l[3] >= bodySize * 1.25 && l[0].trim().length <= 100;
  const isSmall = (l: PageLine) =>
    bodySize > 0 && l[3] > 0 && l[3] < bodySize * 0.88 && !isHead(l);
  const kindOf = (l: PageLine): 'h' | 's' | 'p' => (isHead(l) ? 'h' : isSmall(l) ? 's' : 'p');

  const body = lines.filter((l) => kindOf(l) === 'p');
  const gapsP: number[] = [];
  const gapsS: number[] = [];
  for (let k = 1; k < lines.length; k++) {
    const g = lines[k - 1][1] - lines[k][1];
    if (g <= 0) continue;
    const a = kindOf(lines[k - 1]);
    const b = kindOf(lines[k]);
    if (a === 'p' && b === 'p') gapsP.push(g);
    if (a === 's' && b === 's') gapsS.push(g);
  }
  const normal = median(gapsP);
  const normalSmall = median(gapsS);
  const left = percentile(body.map((l) => l[2]), 0.2);
  const right = percentile(body.map((l) => l[4]), 0.9);
  const indent = Math.max(6, bodySize * 0.6);

  const blocks: RawBlock[] = [];
  let mode: 'p' | 's' | null = null;
  let para: Run[] = [];
  let sizes: number[] = [];
  let heading = '';
  let curInd = false;
  let prev: PageLine | null = null;
  let prevKind: 'h' | 's' | 'p' | null = null;
  let prevText = '';

  const flushPara = () => {
    if (para.length && mode) {
      const m: 'p' | 's' = mode;
      const scale =
        m === 's' && bodySize > 0 ? Math.max(0.7, Math.min(0.95, median(sizes) / bodySize)) : 1;
      splitRuns(para).forEach((rs, j) =>
        blocks.push({ text: runsText(rs), kind: m, runs: rs, scale, ind: m === 'p' && curInd && j === 0 })
      );
    }
    para = [];
    sizes = [];
    mode = null;
  };
  const flushHeading = () => {
    if (heading) blocks.push({ text: heading, kind: 'h' });
    heading = '';
  };

  for (const l of lines) {
    const runs = cleanRuns(l[5]);
    const text = runsText(runs);
    if (!text) continue;
    const kind = kindOf(l);
    if (kind === 'h') {
      flushPara();
      heading = heading ? heading + '\n' + text : text;
      prev = l;
      prevKind = 'h';
      prevText = text;
      continue;
    }
    flushHeading();
    let startNew = false;
    if (mode !== null && mode !== kind) startNew = true;
    else if (prev) {
      const gap = prev[1] - l[1];
      if (prevKind === 'h') startNew = true;
      else if (kind === 'p') {
        if (normal > 0 && gap > normal * 1.4) startNew = true;
        else if (l[2] > left + indent) startNew = true;
        else if (prev[4] < left + (right - left) * 0.7 && SENTENCE_END.test(prevText)) startNew = true;
      } else if (normalSmall > 0 && gap > normalSmall * 1.4) startNew = true;
    }
    if (startNew) flushPara();
    if (!para.length) curInd = kind === 'p' && prevKind !== 'h';
    mode = kind;
    para = para.length ? joinRuns(para, runs) : runs;
    sizes.push(l[3]);
    prev = l;
    prevKind = kind;
    prevText = text;
  }
  flushPara();
  flushHeading();
  return blocks;
}

function parseTocLine(raw: string, loose: boolean): { title: string; printed: string } | null {
  const t = raw.replace(/(?:\s*[.·…]){3,}\s*/g, '\t').replace(/\s+$/, '');
  const strict = t.match(/^(.+?)(?:\s*\t\s*|\s{2,})(\d{1,4}|[ivxl]{1,6})$/);
  const m = strict ?? (loose ? t.match(/^(.+?)\s+(\d{1,4})$/) : null);
  if (!m) return null;
  const title = m[1].replace(/\t/g, ' ').replace(/\s+/g, ' ').trim();
  if (title.length < 2) return null;
  return { title, printed: m[2] };
}

function parseTocEntries(lines: PageLine[], srcs: number[]): RawEntry[] {
  const skip = new Set(['contents', 'table of contents', 'page', 'pages']);

  const run = (loose: boolean): RawEntry[] => {
    const out: RawEntry[] = [];
    let pending = '';
    let pendingX = 0;
    let pendingBox: Box | null = null;
    const boxOf = (l: PageLine, k: number): Box => ({
      p: srcs[k],
      x0: l[2],
      x1: l[4],
      y: l[1],
      h: l[3] > 0 ? l[3] : 11,
    });
    const flush = () => {
      if (pending) out.push({ title: pending, printed: null, x: pendingX, label: true, level: 0, boxes: [] });
      pending = '';
      pendingBox = null;
    };
    for (let k = 0; k < lines.length; k++) {
      const line = lines[k];
      const text = line[0];
      const x = line[2];
      const clean = text.replace(/\t/g, ' ').replace(/\s+/g, ' ').trim();
      if (!clean || skip.has(normText(clean)) || isPageNumberLine(clean)) continue;
      const parsed = parseTocLine(text, loose);
      if (parsed) {
        const continuation =
          pending !== '' &&
          (/^[a-z]/.test(parsed.title) || /(,|-|&|\b(and|of|the|to|in|for|a|an|with|on))$/i.test(pending));
        if (continuation) {
          const boxes = pendingBox ? [pendingBox, boxOf(line, k)] : [boxOf(line, k)];
          out.push({ title: pending + ' ' + parsed.title, printed: parsed.printed, x: pendingX, label: false, level: 0, boxes });
          pending = '';
          pendingBox = null;
        } else {
          flush();
          out.push({ title: parsed.title, printed: parsed.printed, x, label: false, level: 0, boxes: [boxOf(line, k)] });
        }
      } else {
        flush();
        pending = clean;
        pendingX = x;
        pendingBox = boxOf(line, k);
      }
    }
    flush();
    return out;
  };

  let entries = run(false);
  if (entries.filter((e) => !e.label).length < 3) entries = run(true);

  const xs = entries.filter((e) => !e.label).map((e) => e.x);
  const minX = xs.length ? Math.min(...xs) : 0;
  return entries.map((e) =>
    e.label ? e : { ...e, level: Math.max(0, Math.min(2, Math.round((e.x - minX) / 14))) }
  );
}

function isChapterListPage(lines: PageLine[], titles: string[]): boolean {
  if (lines.length < 4) return false;
  const hits = lines.filter((l) => parseTocLine(l[0], false) !== null).length;
  if (hits >= 5 && hits / lines.length >= 0.6) return true;
  if (titles.length < 3) return false;

  const matched = new Set<number>();
  let matchedLines = 0;
  for (const l of lines) {
    const t = normText(l[0]);
    if (t.length < 5) continue;
    const ks: number[] = [];
    for (let k = 0; k < titles.length; k++) {
      const title = titles[k];
      if (title.length >= 5 && (title === t || title.includes(t) || t.includes(title))) ks.push(k);
    }
    if (ks.length === 0 || ks.length > 2) continue;
    ks.forEach((k) => matched.add(k));
    matchedLines++;
  }
  return matched.size >= 3 && matchedLines / lines.length >= 0.4;
}

function resolveEntries(
  entries: RawEntry[],
  heads: string[],
  bodyStart: number,
  pageStart: number[]
): TocItem[] {
  const n = heads.length;
  let offset: number | null = null;
  let cursor = bodyStart;
  const items: TocItem[] = [];
  const headHas = (i: number, title: string) => {
    const t = normText(title).slice(0, 60);
    return t.length >= 3 && heads[i].includes(t);
  };

  for (const e of entries) {
    if (e.label) {
      items.push({ title: e.title, level: 0, target: null, src: null, isLabel: true, boxes: [] });
      continue;
    }
    const printed = e.printed !== null && /^\d+$/.test(e.printed) ? parseInt(e.printed, 10) : null;
    let found = -1;
    if (offset !== null && printed !== null) {
      const pred = printed + offset;
      for (const d of [0, 1, -1, 2, -2, 3, -3]) {
        const i = pred + d;
        if (i >= bodyStart && i < n && headHas(i, e.title)) {
          found = i;
          break;
        }
      }
      if (found < 0 && pred >= bodyStart && pred < n) found = pred;
    } else {
      for (let i = cursor; i < n; i++) {
        if (headHas(i, e.title)) {
          found = i;
          break;
        }
      }
    }
    if (found >= 0) {
      cursor = found;
      if (offset === null && printed !== null) offset = found - printed;
    }
    items.push({
      title: e.title,
      level: e.level,
      target: found >= 0 ? pageStart[found] : null,
      src: found >= 0 ? found : null,
      isLabel: false,
      boxes: e.boxes,
    });
  }
  return items;
}

function buildBook(rawPages: RawItem[][], outline: OutlineItem[]): Book {
  const linePages = Array.from(rawPages, (p) => linesFromItems(p || []));
  const pages = linePages.map((p) => cleanLines(p));
  const n = pages.length;
  const heads = pages.map((p) => normText(p.slice(0, 10).map((l) => l[0]).join(' ')));

  const printed = linePages.map((p) => printedNumber(p));
  const votes = new Map<number, number>();
  printed.forEach((p, i) => {
    if (p !== null && p >= 1) {
      const off = i + 1 - p;
      votes.set(off, (votes.get(off) ?? 0) + 1);
    }
  });
  let bestOff = 0;
  let bestVotes = 0;
  votes.forEach((v, off) => {
    if (v > bestVotes) {
      bestVotes = v;
      bestOff = off;
    }
  });
  const labelFor = (i: number): string => {
    const p = printed[i];
    if (p !== null && p !== undefined && p >= 1) return String(p);
    if (bestVotes >= 5 && i + 1 - bestOff >= 1) return String(i + 1 - bestOff);
    return String(i + 1);
  };

  let tocPage = -1;
  let tocLine = -1;
  outer: for (let i = 0; i < Math.min(n, 40); i++) {
    for (let j = 0; j < Math.min(pages[i].length, 12); j++) {
      const t = normText(pages[i][j][0]);
      if (t === 'contents' || t === 'table of contents') {
        tocPage = i;
        tocLine = j;
        break outer;
      }
    }
  }

  let bodyStart = 0;
  let bodyFirstLine = 0;
  let entries: RawEntry[] = [];
  let note: string | null = null;
  let outlineUsable: OutlineItem[] = [];

  if (tocPage >= 0) {
    const tocLines: PageLine[] = pages[tocPage].slice(tocLine + 1);
    const tocSrcs: number[] = tocLines.map(() => tocPage);
    let last = tocPage;
    for (let i = tocPage + 1; i < Math.min(n, tocPage + 15); i++) {
      const ls = pages[i];
      const hits = ls.filter((l) => parseTocLine(l[0], false) !== null).length;
      if (ls.length > 0 && hits >= 3 && hits / ls.length >= 0.35) {
        tocLines.push(...ls);
        ls.forEach(() => tocSrcs.push(i));
        last = i;
      } else break;
    }
    entries = parseTocEntries(tocLines, tocSrcs);
    const readable = entries.filter((e) => !e.label).length >= 3;
    const candidate = last + 1;
    outlineUsable = outline.filter((o) => o.level <= 1 && o.page - 1 >= candidate && o.page - 1 < n);

    if ((readable || outlineUsable.length >= 3) && candidate < n) {
      bodyStart = candidate;
    } else {
      entries = [];
      bodyStart = tocPage;
      bodyFirstLine = tocLine;
      note = 'The contents page could not be read as a list, so it is shown as plain text.';
    }
  } else {
    outlineUsable = outline.filter((o) => o.level <= 1 && o.page - 1 >= 0 && o.page - 1 < n);
  }

  const titleNorms =
    outlineUsable.length >= 3
      ? outlineUsable.map((o) => normText(o.title))
      : entries.filter((e) => !e.label).map((e) => normText(e.title));
  const dropped = new Set<number>();
  if (note === null) {
    for (let i = bodyStart; i < n; i++) {
      if (isChapterListPage(pages[i], titleNorms)) dropped.add(i);
    }
  }
  dropped.forEach((i) => {
    heads[i] = '';
  });

  const sizes: number[] = [];
  for (let i = bodyStart; i < n; i++) {
    if (dropped.has(i)) continue;
    for (const l of pages[i]) if (l[3] > 0 && l[0].trim().length >= 20) sizes.push(l[3]);
  }
  let bodySize = median(sizes);
  if (bodySize > 0) {
    let all = 0;
    let big = 0;
    for (let i = bodyStart; i < n; i++) {
      if (dropped.has(i)) continue;
      for (const l of pages[i]) {
        all++;
        if (l[3] >= bodySize * 1.25) big++;
      }
    }
    if (all > 0 && big / all > 0.25) bodySize = 0;
  }

  const cleaned = stripRunningLines(pages, bodyStart, dropped, bodySize);
  const bookPages: BookPage[] = [];
  const srcOf: number[] = [];
  const pageStart: number[] = new Array(n).fill(0);
  for (let i = bodyStart; i < n; i++) {
    pageStart[i] = bookPages.length;
    if (dropped.has(i)) continue;
    const lines = i === bodyStart ? cleaned[i].slice(bodyFirstLine) : cleaned[i];
    const raw = buildBlocks(lines, bodySize);
    if (raw.length === 0) continue;
    const idx = bookPages.length;
    bookPages.push({
      label: labelFor(i),
      blocks: raw.map((b) => ({ ...b, page: idx })),
    });
    srcOf.push(i);
  }
  for (let k = 1; k < bookPages.length; k++) {
    const first = bookPages[k].blocks[0];
    const before = bookPages[k - 1].blocks;
    const last = before[before.length - 1];
    if (first && first.kind === 'p' && last && last.kind === 'p' && !SENTENCE_END.test(last.text)) {
      first.ind = false;
    }
  }
  const pageOfSrc = pageStart.map((p) => Math.min(p, Math.max(0, bookPages.length - 1)));

  const flat: Block[] = [];
  const flatStart: number[] = [];
  bookPages.forEach((pg, idx) => {
    flatStart.push(flat.length);
    flat.push(...pg.blocks);
    flat.push({ text: pg.label, kind: 'pb', page: idx });
  });

  let toc: TocItem[] = [];
  if (outlineUsable.length >= 3) {
    toc = outlineUsable.map((o) => ({
      title: o.title.replace(/\s+/g, ' ').trim(),
      level: o.level,
      target: pageStart[o.page - 1],
      src: o.page - 1,
      isLabel: false,
    }));
  }

  const resolved =
    entries.filter((e) => !e.label).length >= 3
      ? resolveEntries(entries, heads, bodyStart, pageStart)
      : [];
  if (toc.length === 0) toc = resolved;
  const links: Link[] = [];
  resolved.forEach((t) => {
    if (!t.boxes || t.boxes.length === 0) return;
    let to: number | null = t.src;
    if (outlineUsable.length >= 3) {
      const nt = normText(t.title);
      const m = outlineUsable.find((o) => normText(o.title) === nt);
      if (m) to = m.page - 1;
    }
    if (to === null) return;
    const target = to;
    t.boxes.forEach((b) => links.push({ ...b, to: target }));
  });

  return { kind: 'pdf', pages: bookPages, flat, flatStart, srcOf, pageOfSrc, toc, links, note };
}
// ---- Finding books online ---------------------------------------------------------------
type SourceKey = 'ia' | 'ol' | 'gutenberg' | 'commons' | 'oapen' | 'doab' | 'google' | 'wikisource' | 'arxiv' | 's2' | 'nasa' | 'libgen' | 'zlibrary' | 'annas';
type SearchResult = {
  format?: string;
  key: string;
  source: SourceKey;
  title: string;
  author: string;
  year: string;
  description: string;
  cover: string | null;
  pages: number | null;
  size: number | null;
  detail: string[];
  ia?: string[];
  anyHost?: boolean;
  getUrl: () => Promise<{ url: string; size: number | null }>;
};
type LibBook = { id: string; key: string; title: string; author: string; file: string; source: string; added: number };

const SOURCES: Array<{ key: SourceKey; label: string; on: boolean }> = [
  { key: 'ia', label: 'Internet Archive', on: true },
  { key: 'ol', label: 'Open Library', on: true },
  { key: 'commons', label: 'Wikimedia Commons', on: true },
  { key: 'oapen', label: 'OAPEN', on: true },
  { key: 'gutenberg', label: 'Project Gutenberg (EPUB)', on: true },
  { key: 'doab', label: 'DOAB', on: true },
  { key: 'google', label: 'Google Books (free)', on: true },
  { key: 'wikisource', label: 'Wikisource (EPUB)', on: true },
  { key: 'libgen', label: 'LibGen', on: true },
  { key: 'annas', label: "Anna's Archive", on: true },
  { key: 'zlibrary', label: 'Z-Library', on: false },
  { key: 'arxiv', label: 'arXiv (papers)', on: false },
  { key: 's2', label: 'Semantic Scholar (papers)', on: false },
  { key: 'nasa', label: 'NASA reports', on: false },
];

const ALLOWED_HOSTS = [
  'archive.org', 'wikimedia.org', 'oapen.org', 'doabooks.org', 'arxiv.org',
  'openlibrary.org', 'gutenberg.org', 'nasa.gov',
  'google.com', 'googleusercontent.com', 'googleapis.com', 'wikisource.org', 'wmcloud.org',
  'libgen.is', 'libgen.li', 'libgen.rs', 'library.lol',
  '1lib.fr', 'z-lib.io', 'z-library.ec', 'z-library.sk',
  'annas-archive.org', 'annas-archive.gl', 'annas-archive.li'
];
function allowedUrl(u: string): boolean {
  const m = u.match(/^https:\/\/([^\/:?#]+)/i);
  if (!m) return false;
  const h = m[1].toLowerCase();
  return ALLOWED_HOSTS.some((a) => h === a || h.endsWith('.' + a));
}
function toHttps(u: string): string {
  return String(u).replace(/^http:\/\//i, 'https://');
}

function stripHtml(v: any): string {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function joinOf(v: any, sep = ', '): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map((x) => String(x)).join(sep);
  return String(v);
}

function formatSize(bytes: number): string {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  if (bytes >= 1e6) return Math.round(bytes / 1e6) + ' MB';
  return Math.max(1, Math.round(bytes / 1e3)) + ' KB';
}

function cleanQuery(q: string): string[] {
  return q
    .replace(/[+&|!(){}\[\]^"~*?:\\\/<>=@#$%;,.]+/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-'))
    .filter(Boolean)
    .slice(0, 8);
}

async function fetchWithTimeout(url: string, ms = 15000, ua?: string, retryCount = 0): Promise<Response> {
  const adjustedMs = ms + (retryCount * 2000);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), adjustedMs);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: ua ? { 'User-Agent': ua } : {},
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r;
  } finally {
    clearTimeout(t);
  }
}
async function getJson(url: string): Promise<any> {
  return (await fetchWithTimeout(url, 15000, getRandomUserAgent())).json();
}
async function getText(url: string): Promise<string> {
  return (await fetchWithTimeout(url, 15000, getRandomUserAgent())).text();
}
async function getTextWithUA(url: string, ua: string, ms = 15000, retryCount = 0): Promise<string> {
  const r = await fetchWithTimeout(url, ms, ua, retryCount);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return await r.text();
}
async function iaPdfUrl(ids: string[]): Promise<{ url: string; size: number | null }> {
  let sawImageOnly = false;
  for (const id of ids.slice(0, 3)) {
    try {
      const meta = await getJson('https://archive.org/metadata/' + encodeURIComponent(id));
      const restricted = meta && meta.metadata && String(meta.metadata['access-restricted-item']) === 'true';
      if (restricted) continue;
      const files: any[] = (meta && meta.files) || [];
      const pdfs = files.filter(
        (f) => /\.pdf$/i.test(String(f.name || '')) && /pdf/i.test(String(f.format || '')) && !/encrypted/i.test(String(f.format || ''))
      );
      const good = pdfs.filter((f) => !/image container/i.test(String(f.format || '')));
      if (good.length === 0 && pdfs.length > 0) sawImageOnly = true;
      const rank = (f: any) => (/^text pdf$/i.test(String(f.format)) ? 0 : /additional text pdf/i.test(String(f.format)) ? 1 : 2);
      good.sort((a, b) => rank(a) - rank(b));
      if (good.length) {
        const f = good[0];
        const path = String(f.name).split('/').map(encodeURIComponent).join('/');
        return { url: 'https://archive.org/download/' + encodeURIComponent(id) + '/' + path, size: f.size ? Number(f.size) : null };
      }
    } catch (e) {
      // try the next copy
    }
  }
  throw new Error(
    sawImageOnly
      ? 'Only a scanned copy exists, which the reader cannot read yet.'
      : 'No free PDF is available for this book.'
  );
}

function parseIa(json: any): SearchResult[] {
  const docs: any[] = (json && json.response && json.response.docs) || [];
  return docs
    .filter((d) => d && d.identifier && d.title)
    .map((d) => {
      const id = String(d.identifier);
      return {
        key: 'ia:' + id,
        source: 'ia' as SourceKey,
        title: stripHtml(joinOf(d.title, ' ')),
        author: stripHtml(joinOf(d.creator)),
        year: String(d.year ?? '').slice(0, 4),
        description: stripHtml(joinOf(d.description, ' ')).slice(0, 1200),
        cover: 'https://archive.org/services/img/' + encodeURIComponent(id),
        pages: null,
        size: null,
        detail: ['Archive item: ' + id].concat(d.language ? ['Language: ' + joinOf(d.language)] : []),
        ia: [id],
        getUrl: () => iaPdfUrl([id]),
      };
    });
}

function parseOl(json: any): SearchResult[] {
  const docs: any[] = (json && json.docs) || [];
  return docs
    .filter((d) => d && d.title && Array.isArray(d.ia) && d.ia.length > 0 && d.public_scan_b !== false)
    .map((d) => {
      const ids: string[] = d.ia.map((x: any) => String(x));
      const subjects: string[] = Array.isArray(d.subject) ? d.subject.slice(0, 8).map((x: any) => String(x)) : [];
      return {
        key: 'ol:' + String(d.key || ids[0]),
        source: 'ol' as SourceKey,
        title: stripHtml(d.title),
        author: stripHtml(joinOf(d.author_name)),
        year: d.first_publish_year ? String(d.first_publish_year) : '',
        description: subjects.length ? 'Subjects: ' + subjects.join(', ') : '',
        cover: d.cover_i ? 'https://covers.openlibrary.org/b/id/' + d.cover_i + '-M.jpg' : null,
        pages: typeof d.number_of_pages_median === 'number' ? d.number_of_pages_median : null,
        size: null,
        detail: ['Scan from the Internet Archive: ' + ids[0]].concat(
          Array.isArray(d.language) && d.language.length ? ['Language: ' + d.language.join(', ')] : []
        ),
        ia: ids,
        getUrl: () => iaPdfUrl(ids),
      };
    });
}

function parseCommons(json: any): SearchResult[] {
  const pagesObj = (json && json.query && json.query.pages) || {};
  const list: any[] = Object.keys(pagesObj).map((k) => pagesObj[k]);
  return list
    .filter((p) => p && p.imageinfo && p.imageinfo[0] && /\.pdf$/i.test(String(p.title || '')))
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .map((p) => {
      const ii = p.imageinfo[0];
      const ext = ii.extmetadata || {};
      const val = (k: string) => stripHtml(ext[k] && ext[k].value);
      const fileTitle = String(p.title).replace(/^File:/i, '').replace(/\.pdf$/i, '').replace(/_/g, ' ');
      const date = val('DateTimeOriginal') || val('DateTime');
      const detail: string[] = ['File: ' + String(p.title).replace(/^File:/i, '')];
      if (val('LicenseShortName')) detail.push('License: ' + val('LicenseShortName'));
      return {
        key: 'commons:' + String(p.pageid || p.title),
        source: 'commons' as SourceKey,
        title: val('ObjectName') || fileTitle,
        author: val('Artist'),
        year: (date.match(/\d{4}/) || [''])[0],
        description: val('ImageDescription').slice(0, 1200),
        cover: ii.thumburl ? toHttps(ii.thumburl) : null,
        pages: typeof ii.pagecount === 'number' ? ii.pagecount : null,
        size: typeof ii.size === 'number' ? ii.size : null,
        detail,
        getUrl: async () => ({ url: toHttps(ii.url), size: typeof ii.size === 'number' ? ii.size : null }),
      };
    });
}

function parseOapen(
  json: any,
  opts?: { base: string; source: SourceKey; prefix: string }
): SearchResult[] {
  const items: any[] = Array.isArray(json) ? json : (json && (json.items || json.results)) || [];
  const base = opts ? opts.base : 'https://library.oapen.org';
  const link = (l: string): string => {
    if (/^\/bitstreams\//.test(l)) return base + '/rest' + l;
    return base + (l.startsWith('/') ? l : '/' + l);
  };
  const out: SearchResult[] = [];
  for (const it of items) {
    if (!it) continue;
    const meta = (key: string): string[] =>
      ((it.metadata as any[]) || []).filter((m) => m && m.key === key).map((m) => stripHtml(m.value));
    const bits: any[] = it.bitstreams || [];
    const pdfs = bits.filter(
      (b) => b && b.retrieveLink && (/pdf/i.test(String(b.mimeType || '')) || /\.pdf$/i.test(String(b.name || '')))
    );
    pdfs.sort((a, b) => (a.bundleName === 'ORIGINAL' ? 0 : 1) - (b.bundleName === 'ORIGINAL' ? 0 : 1));
    const pdf = pdfs[0];
    const title = stripHtml(it.name || meta('dc.title')[0]);
    if (!pdf || !title) continue;
    const thumb = bits.find((b) => b && b.bundleName === 'THUMBNAIL' && b.retrieveLink);
    const people = meta('dc.contributor.author').concat(meta('dc.contributor.editor')).slice(0, 4);
    const detail: string[] = [];
    const publisher = meta('publisher.name')[0] || meta('dc.publisher')[0];
    if (publisher) detail.push('Publisher: ' + publisher);
    if (meta('dc.language')[0]) detail.push('Language: ' + meta('dc.language')[0]);
    if (meta('oapen.relation.isPublishedBy')[0]) detail.push('Published by: ' + meta('oapen.relation.isPublishedBy')[0]);
    if (meta('dc.rights.uri')[0] || meta('dc.rights')[0]) detail.push('License: ' + (meta('dc.rights')[0] || meta('dc.rights.uri')[0]));
    const url = link(String(pdf.retrieveLink));
    const size = pdf.sizeBytes ? Number(pdf.sizeBytes) : null;
    out.push({
      key: (opts ? opts.prefix : 'oapen') + ':' + String(it.handle || it.uuid || title),
      source: opts ? opts.source : 'oapen',
      title,
      author: people.join(', '),
      year: (meta('dc.date.issued')[0] || '').slice(0, 4),
      description: (meta('dc.description.abstract')[0] || '').slice(0, 1200),
      cover: thumb ? link(String(thumb.retrieveLink)) : null,
      pages: null,
      size,
      detail,
      getUrl: async () => ({ url, size }),
    });
  }
  return out;
}

function parseArxiv(xml: string): SearchResult[] {
  const out: SearchResult[] = [];
  const entries = String(xml).split('<entry>').slice(1);
  for (const e of entries) {
    const get = (tag: string): string => {
      const m = e.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>'));
      return m ? stripHtml(m[1]) : '';
    };
    const idm = get('id').match(/abs\/(.+)$/);
    if (!idm) continue;
    let pdfUrl = 'https://arxiv.org/pdf/' + idm[1];
    const linkRe = /<link\b[^>]*>/g;
    let lm: RegExpExecArray | null;
    while ((lm = linkRe.exec(e)) !== null) {
      if (/title="pdf"/.test(lm[0])) {
        const h = lm[0].match(/href="([^"]+)"/);
        if (h) pdfUrl = toHttps(h[1]);
      }
    }
    const names: string[] = [];
    const nameRe = /<name>([\s\S]*?)<\/name>/g;
    let nm: RegExpExecArray | null;
    while ((nm = nameRe.exec(e)) !== null) names.push(stripHtml(nm[1]));
    out.push({
      key: 'arxiv:' + idm[1],
      source: 'arxiv',
      title: get('title'),
      author: names.slice(0, 5).join(', ') + (names.length > 5 ? ' and others' : ''),
      year: get('published').slice(0, 4),
      description: get('summary').slice(0, 1200),
      cover: null,
      pages: null,
      size: null,
      detail: ['arXiv ID: ' + idm[1], 'Research paper, not a book'],
      getUrl: async () => ({ url: pdfUrl, size: null }),
    });
  }
  return out;
}

// === LIBGEN ===
type LibGenRow = {
  md5: string;
  title: string;
  ext: string;
  size: number | null;
  author: string;
  year: string;
};

function parseLibgenHtml(html: string): LibGenRow[] {
  const rows: LibGenRow[] = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let m: RegExpExecArray | null;
  
  while ((m = trRe.exec(html)) !== null) {
    const row = m[1];
    const md5m = row.match(/\b([a-f0-9]{32})\b/i);
    if (!md5m) continue;
    const md5 = md5m[1].toLowerCase();
    
    const anchorRe = /<a\s+([^>]*)>([\s\S]*?)<\/a>/gi;
    let a: RegExpExecArray | null;
    let title = '';
    
    while ((a = anchorRe.exec(row)) !== null) {
      const href = a[1];
      let text = stripHtml(a[2]).trim();

      // Skip tooltip / data-attribute anchors that only carry metadata.
      if (href.includes('data-toggle') || href.includes('data-placement') || href.includes('data-html')) continue;
      // Skip mirror labels and download links.
      if (/^(libgen(\.\w+)?|library\.lol|libgen\.gs|libgen\.pm|libgen\.is|libgen\.rs|libgen\.li|libgen\.lc|libgen\.vg|libgen\.la|libgen\.bz|libgen\.gl|libgen\.st|cdn|torrent|torrents|magzdb|nexus|1lib|z-lib|zlibrary)$/.test(text)) continue;
      if (/\/(get\.php|ads\.php|torrents?\.php|\/main\/)/i.test(href)) continue;

      // First clean anchor text is the title; prefer the one containing md5=.
      if (!title || href.includes('md5=') && text.length > title.length) {
        title = text;
      }
    }
    if (!title || title.length < 2) continue;
    
    // LibGen serves many formats (pdf, epub, mobi, azw3, fb2, txt, doc, cbz, djvu, ...).
    // Match the real extension so the app shows the correct format and filters sensibly.
    const extm = row.match(/\b(pdf|mobi|epub|mobi|azw3|fb2|txt|doc|docx|cbz|djvu)\b/i);
    const ext = (extm ? extm[1].toLowerCase() : '') || 'unknown';
    const sizem = row.match(/(\d+(?:\.\d+)?)\s*(MB|KB|GB|B)\b/i);
    let size: number | null = null;
    if (sizem) {
      const n = parseFloat(sizem[1]);
      const u = sizem[2].toUpperCase();
      size = u === 'GB' ? n * 1e9 : u === 'MB' ? n * 1e6 : u === 'KB' ? n * 1e3 : n;
    }
    rows.push({ md5, title, ext, size, author: '', year: '' });
  }
  return rows;
}

function libgenResult(row: LibGenRow, mirror: string): SearchResult {
  return {
    key: 'libgen:' + row.md5,
    source: 'libgen',
    format: row.ext,
    title: row.title,
    author: '',
    year: '',
    description: '',
    cover: null,
    pages: null,
    size: row.size,
    detail: ['LibGen MD5: ' + row.md5, 'Mirror: ' + mirror.replace(/^https?:\/\//, '')],
    getUrl: async () => {
      const primary = cachedLibgenMirror?.base ?? (await findLiveLibgenMirror());
      const order = primary
        ? [primary, ...CANDIDATE_MIRRORS.filter((m) => m !== primary)]
        : CANDIDATE_MIRRORS;
      for (const m of order) {
        const url = m + '/get.php?md5=' + row.md5;
        try {
          const r = await fetchWithTimeout(url, 8000);
          // LibGen returns 404 for files that are no longer available; skip those
          // mirrors and try the next one.
          if (r.ok) return { url, size: row.size };
        } catch {
          // try next mirror
        }
      }
      throw new Error('All LibGen mirrors failed for this file.');
    },
  };
}

const CANDIDATE_MIRRORS = [
  'https://libgen.li',
  'https://libgen.vg',
  'https://libgen.is',
  'https://libgen.rs',
  'https://libgen.gs',
  'https://libgen.st',
];

let cachedLibgenMirror: { base: string; at: number } | null = null;

async function checkMirrorHealth(base: string): Promise<boolean> {
  try {
    const r = await fetchWithTimeout(base + '/', 5000);
    return r.ok;
  } catch {
    return false;
  }
}

async function getHealthyMirror(mirrors: MirrorEntry[]): Promise<string | null> {
  for (const base of mirrors) {
    if (await checkMirrorHealth(base.url)) {
      return base.url;
    }
  }
  return null;
}

async function findLiveLibgenMirror(): Promise<string | null> {
  if (cachedLibgenMirror && Date.now() - cachedLibgenMirror.at < 5 * 60 * 1000) {
    return cachedLibgenMirror.base;
  }
  const base = await getHealthyMirror(LIBGEN_MIRRORS);
  if (base) {
    cachedLibgenMirror = { base, at: Date.now() };
  }
  return base;
}

async function searchLibgen(q: string): Promise<SearchResult[]> {
  const words = cleanQuery(q);
  if (!words.length) return [];
  const base = await findLiveLibgenMirror();
  if (!base) return [];
  try {
    const url =
      base + '/index.php?req=' + encodeURIComponent(words.join(' ')) +
      '&columns[]=t&columns[]=a&objects[]=f&open=0&res=25&view=simple&phrase=1&display=table';
    const UA = getRandomUserAgent();
    const html = await getTextWithUA(url, UA);

    const rows = parseLibgenHtml(html);
    return rows.map((r) => libgenResult(r, base));
  } catch {
    return [];
  }
}

// === ZLIB ===
let zlibAuth: { userid: string; userkey: string } | null = null;
export function setZlibAuth(userid: string, userkey: string) {
  zlibAuth = { userid, userkey };
}

type ZlibBook = {
  id: number | string;
  hash: string;
  title: string;
  author?: string;
  year?: number | string;
  extension?: string;
  filesize?: number;
  cover?: string;
  description?: string;
};

async function searchZlibrary(q: string): Promise<SearchResult[]> {
  if (!zlibAuth) return [];
  const words = cleanQuery(q);
  if (!words.length) return [];

  for (const base of ZLIBRARY_MIRRORS) {
    try {
      const url = base + '/eapi/book/search?message=' + encodeURIComponent(words.join(' ')) + '&limit=20';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      let json: any;
      try {
        const r = await fetch(url, {
          signal: ctrl.signal,
          headers: {
            'remix-userid': zlibAuth.userid,
            'remix-userkey': zlibAuth.userkey,
            'User-Agent': getRandomUserAgent(),
            Accept: 'application/json',
          },
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        json = await r.json();
      } finally {
        clearTimeout(timer);
      }
      const books: ZlibBook[] = (json && json.books) || [];
      return books
        .filter((b) => b && b.id && b.hash && b.title)
        .map((b) => {
          const ext = String(b.extension || 'pdf').toLowerCase() === 'epub' ? 'epub' : 'pdf';
          return {
            key: 'zlibrary:' + String(b.id),
            source: 'zlibrary' as SourceKey,
            format: ext as 'pdf' | 'epub',
            title: stripHtml(b.title),
            author: stripHtml(b.author || ''),
            year: b.year ? String(b.year) : '',
            description: stripHtml(b.description || '').slice(0, 1000),
            cover: b.cover || null,
            pages: null,
            size: typeof b.filesize === 'number' ? b.filesize : null,
            detail: ['Z-Library ID: ' + b.id, 'Download limit depends on your account'],
            getUrl: async () => ({
              url: base + '/eapi/book/' + b.id + '/' + b.hash + '/file',
              size: typeof b.filesize === 'number' ? b.filesize : null,
            }),
          };
        });
    } catch {
      // try next base
    }
  }
  return [];
}
// === ANNAS ===
// === ANNAS ===
import { isChallengePage } from '@/services/annas-archive/mirror-engine';
import { CookieJar } from '@/services/annas-archive/cookie-jar';
import { parseAnnasHtml, type SearchResult as AnnasSearchResult } from '@/services/annas-archive/annas-search-service';
import { fetchDetailMetadata, type DetailMetadata } from '@/services/annas-archive/detail-metadata';

async function searchAnnas(
  q: string,
  setScraperUrl: (url: string | null) => void,
  annasResolverRef: React.MutableRefObject<((results: SearchResult[]) => void) | null>
): Promise<SearchResult[]> {
  const words = cleanQuery(q);
  if (words.length === 0) return [];
  const text = words.join(' ');

  const jar = new CookieJar();
  const best = await findAnnasMirror(ANNA_MIRRORS, text);
  if (!best) {
    setScraperUrl(null);
    annasResolverRef.current = null;
    return [];
  }

  const uri = `${best.url}/search?q=${encodeURIComponent(text)}&display=table`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);

  try {
    // First request captures the Cloudflare challenge cookies so we can replay them.
    console.log('[annas-debug] uri=', uri);
    const first = await fetch(uri, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)',
        Accept: 'text/html',
      },
      signal: controller.signal,
    });
    const firstBody = await first.text();
    console.log('[annas-debug] firstBody.length=', firstBody.length);
    jar.captureFromDocument(best.url, firstBody);

    const parsed = parseAnnasHtml(firstBody, best.url);
    console.log('[annas-debug] parsed.length=', parsed.length);
    if (parsed.length > 0) {
      const results = await convertAnnasResults(parsed, best.url);
      annasResolverRef.current?.(results);
      annasResolverRef.current = null;
      setScraperUrl(null);
      return results;
    }

    // Challenge page — try the next mirror.
    setScraperUrl(null);
    const next = await findAnnasMirror(ANNA_MIRRORS, text);
    if (next && next.url !== best.url) {
      const nextUri = `${next.url}/search?q=${encodeURIComponent(text)}&display=table`;
      const controller2 = new AbortController();
      const timeout2 = setTimeout(() => controller2.abort(), 20_000);
      try {
        const second = await fetch(nextUri, {
          method: 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)',
            Accept: 'text/html',
            Cookie: jar.toHeader(next.url) ?? '',
          },
          signal: controller2.signal,
        });
        const secondBody = await second.text();
        const secondParsed = parseAnnasHtml(secondBody, next.url);
        if (secondParsed.length > 0) {
          const results = await convertAnnasResults(secondParsed, next.url);
          annasResolverRef.current?.(results);
          annasResolverRef.current = null;
          setScraperUrl(null);
          return results;
        }
      } finally {
        clearTimeout(timeout2);
        controller2.abort();
      }
    }

    annasResolverRef.current = null;
    setScraperUrl(null);
    return [];
  } catch (e) {
    annasResolverRef.current = null;
    setScraperUrl(null);
    return [];
  }
}

const isChallenge = (text: string): boolean => {
  return text.includes('Checking your browser') || isChallengePage(text);
};

async function convertAnnasResults(
  parsed: AnnasSearchResult[],
  baseUrl: string
): Promise<SearchResult[]> {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    const id = item.id;
    if (seen.has(id)) continue;
    seen.add(id);
    results.push({
      key: `annas:${id}`,
      source: 'annas',
      format: 'epub',
      title: item.title,
      author: item.author,
      year: item.year ? String(item.year) : '',
      description: item.description,
      cover: null,
      pages: null,
      size: item.size ?? null,
      detail: [`Anna's Archive: ${item.title}`],
      getUrl: async () => {
        try {
          const detailUrl = `${baseUrl}/books/${id}`;
          const r = await fetchWithTimeout(detailUrl, 8000);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return { url: detailUrl, size: item.size ?? null };
        } catch {
          return { url: `${baseUrl}/download/${id}`, size: item.size ?? null };
        }
      },
    });
  }
  return results;
}

/**
 * Fetch per-book metadata (format / year / language / cover / size) from the
 * detail page. This works today even though the direct download is currently
 * account-gated, so the results list can show real format/size/year info.
 */
export async function fetchAnnasMetadata(
  bookId: string,
  baseUrl: string,
): Promise<DetailMetadata> {
  return fetchDetailMetadata(bookId, baseUrl);
}

async function findAnnasMirror(
  entries: typeof ANNA_MIRRORS,
  query: string,
): Promise<MirrorEntry | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let lastErr: unknown = null;
  for (const entry of entries) {
    try {
      // Use the real query (not a benign ping) so we validate the mirror actually
      // serves book results. Anna's Archive's `__ping__` endpoint returns a 200 with
      // no challenge but matches zero results, so a mirror could pass that check yet
      // yield nothing. We therefore reject both challenge pages AND tiny/stub responses
      // (e.g. a dead mirror that only serves ~1KB) so the app only ever uses a mirror
      // that actually returns book results.
      const res = await fetch(`${entry.url}/search?q=${encodeURIComponent(query)}&display=table`, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)',
          Accept: 'text/html',
        },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.text();
      // Reject tiny/stub responses. A dead mirror (e.g. a parked domain) may return a
      // small, non-challenge HTML page that matches zero book links. We require a real
      // search payload so the picked mirror actually serves results.
      if (body.length < 8_000) continue;
      if (isChallenge(body)) continue;
      clearTimeout(timeout);
      return entry;
    } catch (err) {
      lastErr = err;
    }
  }
  clearTimeout(timeout);
  return null;
}
async function searchSource(
  src: SourceKey, 
  q: string,
  setScraperUrl: (url: string | null) => void,
  annasResolverRef: React.MutableRefObject<((results: SearchResult[]) => void) | null>
): Promise<SearchResult[]> {
  const words = cleanQuery(q);
  if (words.length === 0) return [];
  const text = words.join(' ');
  
  if (src === 'ia') {
    const term = (w: string) => (w.includes('-') ? '"' + w.toLowerCase() + '"' : w.toLowerCase());
    const filters =
      ' AND mediatype:texts AND format:("Text PDF" OR "Additional Text PDF") AND -access-restricted-item:true';
    const iaUrl = (lucene: string) =>
      'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(lucene) +
      ['identifier', 'title', 'creator', 'year', 'description', 'language'].map((f) => '&fl[]=' + f).join('') +
      '&rows=25&page=1&output=json';
    const fielded = words.map((w) => '(title:' + term(w) + ' OR creator:' + term(w) + ')').join(' AND ');
    const strict = parseIa(await getJson(iaUrl('(' + fielded + ')' + filters)));
    if (strict.length > 0) return strict;
    return parseIa(await getJson(iaUrl('(' + words.map(term).join(' AND ') + ')' + filters)));
  }
  if (src === 'ol') {
    const url =
      'https://openlibrary.org/search.json?q=' + encodeURIComponent(text) +
      '&has_fulltext=true&ebook_access=public&limit=40&fields=key,title,author_name,first_publish_year,cover_i,ia,public_scan_b,number_of_pages_median,language,subject';
    return parseOl(await getJson(url));
  }
  if (src === 'commons') {
    const url =
      'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=15' +
      '&gsrsearch=' + encodeURIComponent('filetype:pdf ' + text) +
      '&prop=imageinfo&iiprop=' + encodeURIComponent('url|size|extmetadata') + '&iiurlwidth=240';
    return parseCommons(await getJson(url));
  }
  if (src === 'oapen') {
    const url = 'https://library.oapen.org/rest/search?query=' + encodeURIComponent(text) + '&expand=metadata,bitstreams&limit=15';
    return parseOapen(await getJson(url));
  }
  if (src === 'gutenberg') {
    return parseGutenberg(await getJson('https://gutendex.com/books/?search=' + encodeURIComponent(text)));
  }
  if (src === 'doab') {
    const url = 'https://directory.doabooks.org/rest/search?query=' + encodeURIComponent(text) + '&expand=metadata,bitstreams&limit=15';
    return parseOapen(await getJson(url), { base: 'https://directory.doabooks.org', source: 'doab', prefix: 'doab' });
  }
  if (src === 'nasa') {
    return parseNasa(await postJson('https://ntrs.nasa.gov/api/citations/search', { q: text, page: { size: 15, from: 0 } }));
  }
  if (src === 'google') {
    const url =
      'https://www.googleapis.com/books/v1/volumes?q=' + encodeURIComponent(text) +
      '&filter=free-ebooks&printType=books&maxResults=20';
    return parseGoogle(await getJson(url));
  }
  if (src === 'wikisource') {
    const url =
      'https://en.wikisource.org/w/api.php?action=query&list=search&format=json&origin=*&srnamespace=0&srlimit=25&srprop=snippet' +
      '&srsearch=' + encodeURIComponent(text);
    return parseWikisource(await getJson(url));
  }
  if (src === 's2') {
    const url =
      'https://api.semanticscholar.org/graph/v1/paper/search?query=' + encodeURIComponent(text) +
      '&limit=20&openAccessPdf&fields=' + encodeURIComponent('title,authors,year,abstract,openAccessPdf');
    return parseS2(await getJson(url));
  }
  if (src === 'libgen') {
    return searchLibgen(text);
  }
  if (src === 'annas') {
    return searchAnnas(text, setScraperUrl, annasResolverRef);
  }
  if (src === 'zlibrary') {
    return searchZlibrary(text);
  }
  
  const url =
    'https://export.arxiv.org/api/query?search_query=' + words.map((w) => 'all:' + encodeURIComponent(w)).join('+AND+') +
    '&max_results=15&sortBy=relevance';
  return parseArxiv(await getText(url));
}

function parseGoogle(json: any): SearchResult[] {
  const items: any[] = (json && json.items) || [];
  const out: SearchResult[] = [];
  for (const it of items) {
    const v = it && it.volumeInfo;
    const a = it && it.accessInfo;
    if (!v || !v.title || !a) continue;
    const epub = a.epub && a.epub.isAvailable && a.epub.downloadLink ? toHttps(String(a.epub.downloadLink)) : null;
    const pdf = a.pdf && a.pdf.isAvailable && a.pdf.downloadLink ? toHttps(String(a.pdf.downloadLink)) : null;
    const url = epub || pdf;
    if (!url) continue;
    const format: 'epub' | 'pdf' = epub ? 'epub' : 'pdf';
    const img = v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
    const detail: string[] = ['Google Books ID: ' + it.id, 'Format: ' + format.toUpperCase()];
    if (a.publicDomain) detail.push('Public domain');
    if (v.language) detail.push('Language: ' + v.language);
    if (v.publisher) detail.push('Publisher: ' + stripHtml(v.publisher));
    out.push({
      key: 'google:' + String(it.id),
      source: 'google',
      format,
      title: stripHtml(v.title) + (v.subtitle ? ': ' + stripHtml(v.subtitle) : ''),
      author: stripHtml(joinOf(v.authors)),
      year: String(v.publishedDate || '').slice(0, 4),
      description: stripHtml(v.description || '').slice(0, 1200),
      cover: img ? toHttps(String(img)) : null,
      pages: typeof v.pageCount === 'number' && v.pageCount > 0 ? v.pageCount : null,
      size: null,
      detail,
      getUrl: async () => ({ url, size: null }),
    });
  }
  return out;
}

function parseWikisource(json: any): SearchResult[] {
  const hits: any[] = (json && json.query && json.query.search) || [];
  return hits
    .filter((h) => h && h.title && !String(h.title).includes('/'))
    .map((h) => {
      const title = String(h.title);
      return {
        key: 'wikisource:' + String(h.pageid || title),
        source: 'wikisource' as SourceKey,
        format: 'epub' as const,
        title,
        author: '',
        year: '',
        description: stripHtml(h.snippet || ''),
        cover: null,
        pages: null,
        size: null,
        detail: ['English Wikisource page: ' + title, 'Converted to EPUB by Wikisource Export'],
        getUrl: async () => ({
          url: 'https://ws-export.wmcloud.org/?format=epub&lang=en&page=' + encodeURIComponent(title),
          size: null,
        }),
      };
    });
}

function parseS2(json: any): SearchResult[] {
  const rows: any[] = (json && json.data) || [];
  const out: SearchResult[] = [];
  for (const p of rows) {
    const url = p && p.openAccessPdf && p.openAccessPdf.url ? toHttps(String(p.openAccessPdf.url)) : '';
    if (!p || !p.title || !/^https:\/\//i.test(url)) continue;
    const names: string[] = (p.authors || []).map((x: any) => String((x && x.name) || '')).filter(Boolean);
    out.push({
      key: 's2:' + String(p.paperId),
      source: 's2',
      title: stripHtml(p.title),
      author: names.slice(0, 5).join(', ') + (names.length > 5 ? ' and others' : ''),
      year: p.year ? String(p.year) : '',
      description: stripHtml(p.abstract || '').slice(0, 1200),
      cover: null,
      pages: null,
      size: null,
      detail: ['Open-access copy: ' + url.replace(/^https:\/\/([^\/]+).*$/, '$1'), 'Research paper, not a book'],
      anyHost: true,
      getUrl: async () => ({ url, size: null }),
    });
  }
  return out;
}

function searchNorm(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function scoreResult(r: SearchResult, q: string): number {
  const words = searchNorm(q).split(' ').filter(Boolean);
  if (words.length === 0) return 0;
  const titleN = searchNorm(r.title);
  const title = ' ' + titleN + ' ';
  const author = ' ' + searchNorm(r.author) + ' ';
  const desc = ' ' + searchNorm(r.description) + ' ';
  let score = 0;
  let hits = 0;
  for (const w of words) {
    if (title.includes(' ' + w + ' ')) {
      score += 10;
      hits++;
    } else if (author.includes(' ' + w + ' ')) {
      score += 8;
      hits++;
    } else if (title.includes(' ' + w) || author.includes(' ' + w)) {
      score += 4;
      hits++;
    } else if (desc.includes(' ' + w)) {
      score += 1;
    }
  }
  score += (hits / words.length) * 20;
  const phrase = words.join(' ');
  if (title.includes(' ' + phrase + ' ')) score += 15;
  if (titleN === phrase) score += 10;
  if (r.source === 'arxiv' || r.source === 's2' || r.source === 'nasa') score -= 5;
  return score;
}

function mergeResults(lists: SearchResult[][], q: string): SearchResult[] {
  const olIds = new Set<string>();
  lists.forEach((l) => l.forEach((r) => r.source === 'ol' && (r.ia || []).forEach((x) => olIds.add(x))));
  const scored: Array<{ r: SearchResult; score: number; order: number }> = [];
  lists.forEach((l, li) =>
    l.forEach((r, i) => {
      if (r.source === 'ia' && r.ia && olIds.has(r.ia[0])) return;
      scored.push({ r, score: scoreResult(r, q) - i * 0.5, order: li * 1000 + i });
    })
  );
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  const out: SearchResult[] = [];
  const seenKeys = new Set<string>();
  const seenBooks = new Set<string>();
  for (const { r } of scored) {
    if (seenKeys.has(r.key)) continue;
    seenKeys.add(r.key);
    const authorLast = searchNorm(r.author.split(',')[0]).split(' ').pop() || '';
    if (authorLast) {
      const book = searchNorm(r.title).slice(0, 80) + '|' + authorLast + '|' + (r.format || 'pdf');
      if (seenBooks.has(book)) continue;
      seenBooks.add(book);
    }
    out.push(r);
  }
  return out;
}

async function postJson(url: string, body: any, ms = 15000): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

function parseGutenberg(json: any): SearchResult[] {
  const rows: any[] = (json && json.results) || [];
  const out: SearchResult[] = [];
  for (const b of rows) {
    if (!b || !b.title || b.copyright === true) continue;
    const f: Record<string, string> = b.formats || {};
    const epubKey = Object.keys(f).find((k) => /^application\/epub\+zip/i.test(k));
    if (!epubKey) continue;
    const url = toHttps(String(f[epubKey]));
    const names: string[] = (b.authors || [])
      .map((a: any) => String((a && a.name) || ''))
      .filter(Boolean)
      .map((n: string) => n.replace(/^([^,]+),\s*(.+)$/, '$2 $1'));
    const subjects: string[] = Array.isArray(b.subjects) ? b.subjects.slice(0, 6).map((x: any) => String(x)) : [];
    const summary = Array.isArray(b.summaries) && b.summaries[0] ? stripHtml(b.summaries[0]) : '';
    const detail: string[] = ['Project Gutenberg book #' + b.id, 'Free to read: public domain in the USA'];
    if (Array.isArray(b.languages) && b.languages.length) detail.push('Language: ' + b.languages.join(', '));
    if (typeof b.download_count === 'number') detail.push('Downloads: ' + b.download_count);
    out.push({
      key: 'gutenberg:' + String(b.id),
      source: 'gutenberg',
      format: 'epub',
      title: stripHtml(b.title),
      author: names.slice(0, 4).join(', '),
      year: '',
      description: (summary || (subjects.length ? 'Subjects: ' + subjects.join('; ') : '')).slice(0, 1200),
      cover: f['image/jpeg'] ? toHttps(String(f['image/jpeg'])) : null,
      pages: null,
      size: null,
      detail,
      getUrl: async () => ({ url, size: null }),
    });
  }
  return out;
}

function parseNasa(json: any): SearchResult[] {
  const rows: any[] = (json && json.results) || [];
  const out: SearchResult[] = [];
  for (const r of rows) {
    if (!r || !r.title) continue;
    if (r.distribution && String(r.distribution).toUpperCase() !== 'PUBLIC') continue;
    const dls: any[] = Array.isArray(r.downloads) ? r.downloads : [];
    const withPdf = dls.find((d) => d && d.links && d.links.pdf);
    if (!withPdf) continue;
    const link = String(withPdf.links.pdf);
    const url = /^https?:/i.test(link)
      ? toHttps(link)
      : 'https://ntrs.nasa.gov' + (link.startsWith('/') ? '' : '/') + link;
    const names: string[] = ((r.authorAffiliations as any[]) || [])
      .map((a) => (a && a.meta && a.meta.author && a.meta.author.name ? String(a.meta.author.name) : ''))
      .filter(Boolean);
    const pub = (r.publications && r.publications[0] && r.publications[0].publicationDate) || r.created || '';
    const detail: string[] = ['NASA report ' + String(r.id)];
    if (r.center && r.center.name) detail.push('NASA center: ' + stripHtml(r.center.name));
    out.push({
      key: 'nasa:' + String(r.id),
      source: 'nasa',
      title: stripHtml(r.title),
      author: names.slice(0, 5).join(', ') + (names.length > 5 ? ' and others' : ''),
      year: ((String(pub).match(/\d{4}/) || [''])[0]) as string,
      description: stripHtml(r.abstract).slice(0, 1200),
      cover: null,
      pages: null,
      size: null,
      detail,
      getUrl: async () => ({ url, size: null }),
    });
  }
  return out;
}

type EpubBlock = { k: 'p' | 'h' | 's'; r: Array<[string, number]>; q?: number };
type EpubChunk = { file: number; blocks: EpubBlock[]; ids: Record<string, number> };
type EpubTocEntry = { title: string; file: number; frag: string; level: number };
const EPUB_PAGE_CHARS = 1800;

function buildEpubBook(chunksIn: Array<EpubChunk | undefined>, tocIn: EpubTocEntry[]): Book {
  const chunks = chunksIn
    .filter((c): c is EpubChunk => !!c && Array.isArray(c.blocks) && c.blocks.length > 0)
    .sort((a, b) => a.file - b.file);
  const pages: BookPage[] = [];
  const fileStart = new Map<number, number>();
  const anchor = new Map<string, number>();
  const headings: Array<{ title: string; page: number }> = [];

  for (const ch of chunks) {
    let used = 0;
    const newPage = () => {
      pages.push({ label: String(pages.length + 1), blocks: [] });
      used = 0;
    };
    newPage();
    fileStart.set(ch.file, pages.length - 1);
    const pageOfBlock: number[] = [];
    let prevKind: string | null = null;
    let prevText = '';
    let gotHeading = false;

    ch.blocks.forEach((b, bi) => {
      const runs: Run[] = b.r.map(([t, st]) => ({ t, b: (st & 1) !== 0, i: (st & 2) !== 0 }));
      const text = runsText(runs);
      if (!text.trim()) return;
      const pieces = b.k === 'h' ? [runs] : splitRuns(runs);
      pieces.forEach((rs, j) => {
        const piece = runsText(rs);
        const cost = b.k === 'h' ? 400 : piece.length;
        const cur = pages[pages.length - 1];
        if (cur.blocks.length > 0 && (used + cost > EPUB_PAGE_CHARS || (b.k === 'h' && used > EPUB_PAGE_CHARS * 0.5))) {
          newPage();
        }
        const idx = pages.length - 1;
        if (j === 0) pageOfBlock[bi] = idx;
        const blk: Block =
          b.k === 'h'
            ? { text: piece, kind: 'h', page: idx }
            : {
                text: piece,
                kind: b.k,
                page: idx,
                runs: rs,
                scale: b.k === 's' ? 0.85 : 1,
                ind: b.k === 'p' && !b.q && j === 0 && prevKind !== 'h' && prevText !== '* * *' && piece !== '* * *',
              };
        pages[idx].blocks.push(blk);
        used += cost;
      });
      if (b.k === 'h' && !gotHeading && bi < 4) {
        gotHeading = true;
        headings.push({ title: text.replace(/\n+/g, ' - '), page: pageOfBlock[bi] });
      }
      prevKind = b.k;
      prevText = text;
    });

    if (pages[pages.length - 1].blocks.length === 0) {
      pages.pop();
      fileStart.delete(ch.file);
    }
    Object.keys(ch.ids || {}).forEach((id) => {
      let pg: number | undefined = pageOfBlock[ch.ids[id]];
      for (let k = ch.ids[id]; pg === undefined && k < ch.blocks.length; k++) pg = pageOfBlock[k];
      anchor.set(ch.file + '#' + id, pg === undefined ? Math.max(0, pages.length - 1) : pg);
    });
  }

  let toc: TocItem[] = [];
  for (const e of tocIn || []) {
    if (!e || !e.title) continue;
    const key = e.file + '#' + e.frag;
    const target = e.frag && anchor.has(key) ? anchor.get(key) : fileStart.get(e.file);
    if (target === undefined) continue;
    toc.push({ title: e.title, level: Math.max(0, Math.min(2, e.level || 0)), target, src: null, isLabel: false });
  }
  if (toc.length < 2 && headings.length >= 3) {
    toc = headings.map((h) => ({ title: h.title, level: 0, target: h.page, src: null, isLabel: false }));
  }

  const flat: Block[] = [];
  const flatStart: number[] = [];
  pages.forEach((pg, idx) => {
    flatStart.push(flat.length);
    flat.push(...pg.blocks);
    flat.push({ text: pg.label, kind: 'pb', page: idx });
  });
  return { kind: 'epub', pages, flat, flatStart, srcOf: [], pageOfSrc: [], toc, links: [], note: null };
}

const LINE_H = 1.45;
const HEAD_SCALE = 1.7;

function fitFont(blocks: Block[], width: number, height: number, max: number, serif: boolean): number {
  const cw = serif ? 0.5 : 0.53;
  const need = (f: number): number => {
    let h = 0;
    for (const b of blocks) {
      if (b.kind === 'pb') continue;
      if (b.kind === 'h') {
        const size = f * HEAD_SCALE;
        b.text.split('\n').forEach((t) => {
          h += Math.max(1, Math.ceil((t.length * cw * size * 1.07) / width)) * size * 1.25;
        });
        h += f * 2.6;
      } else {
        const size = f * (b.kind === 's' ? b.scale ?? 0.85 : 1);
        const chars = b.text.length + (b.kind === 'p' && b.ind ? 3 : 0);
        h += Math.max(1, Math.ceil((chars * cw * size * 1.07) / width)) * size * LINE_H;
        if (b.kind === 's') h += size * 0.8;
      }
    }
    return h;
  };
  for (let f = max; f > 11; f -= 0.5) if (need(f) <= height) return f;
  return Math.min(max, 11);
}

// ---------------------------------------------------------------------------
// Reader themes and view modes
// ---------------------------------------------------------------------------
const THEMES = {
  paper: { name: 'Light', bg: '#FAF7F0', text: '#2B2B2B', muted: '#8A857A', bar: '#EFEADD' },
  sepia: { name: 'Beige', bg: '#F1E4C8', text: '#4A3B25', muted: '#8F7B5A', bar: '#E6D5B0' },
  night: { name: 'Dark', bg: '#16181D', text: '#C9CED6', muted: '#6B7280', bar: '#20232A' },
} as const;
type ThemeKey = keyof typeof THEMES;

// Reading fonts. iOS ships these typefaces; Android only has its own system families, so it gets its own list.
type ReadingFont = { key: string; label: string; family: string; serif: boolean };
const READING_FONTS: ReadingFont[] =
  Platform.OS === 'android'
    ? [
        { key: 'serif', label: 'Noto Serif', family: 'serif', serif: true },
        { key: 'sans', label: 'Roboto', family: 'sans-serif', serif: false },
        { key: 'sans-light', label: 'Roboto Light', family: 'sans-serif-light', serif: false },
        { key: 'sans-condensed', label: 'Roboto Condensed', family: 'sans-serif-condensed', serif: false },
      ]
    : [
        { key: 'georgia', label: 'Georgia', family: 'Georgia', serif: true },
        { key: 'iowan', label: 'Iowan Old Style', family: 'Iowan Old Style', serif: true },
        { key: 'palatino', label: 'Palatino', family: 'Palatino', serif: true },
        { key: 'baskerville', label: 'Baskerville', family: 'Baskerville', serif: true },
        { key: 'times', label: 'Times New Roman', family: 'Times New Roman', serif: true },
        { key: 'system', label: 'San Francisco', family: 'System', serif: false },
        { key: 'avenir', label: 'Avenir Next', family: 'Avenir Next', serif: false },
        { key: 'helvetica', label: 'Helvetica Neue', family: 'Helvetica Neue', serif: false },
      ];
type Theme = (typeof THEMES)[ThemeKey];

type ViewMode = 'scroll' | 'pages' | 'original';
const MODE_CHOICES: Array<{ key: ViewMode; label: string }> = [
  { key: 'scroll', label: 'Scroll' },
  { key: 'pages', label: 'Pages' },
  { key: 'original', label: 'Original' },
];
// Placeholder kept in state while a file is being extracted, so the UI stays in
// the loading state instead of flashing the empty-state hint. Cleared on error.
const LOADING_BOOK: Book = {
  kind: 'pdf',
  pages: [],
  flat: [],
  flatStart: [],
  srcOf: [],
  pageOfSrc: [],
  toc: [],
  links: [],
  note: null,
};

function renderBlockPure(b: Block, f: number, theme: Theme, fontFamily: string) {
  if (b.kind === 'pb') {
    return (
      <View style={[styles.pb, { marginVertical: f * 1.1 }]}>
        <View style={[styles.pbLine, { backgroundColor: theme.muted + '66' }]} />
        <Text style={[styles.pbText, { color: theme.muted }]}>{b.text}</Text>
        <View style={[styles.pbLine, { backgroundColor: theme.muted + '66' }]} />
      </View>
    );
  }
  if (b.kind === 'h') {
    return (
      <Text
        style={{
          color: theme.text,
          fontFamily,
          fontSize: f * HEAD_SCALE,
          lineHeight: f * HEAD_SCALE * 1.25,
          fontWeight: '700',
          textAlign: 'center',
          marginTop: f * 1.6,
          marginBottom: f,
        }}
      >
        {b.text}
      </Text>
    );
  }
  const size = f * (b.kind === 's' ? b.scale ?? 0.85 : 1);
  const styled = !!b.runs && b.runs.some((r) => r.b || r.i);
  const lead = b.kind === 'p' && b.ind ? '\u2003\u2002' : '';
  return (
    <Text
      style={{
        color: theme.text,
        fontFamily,
        fontSize: size,
        lineHeight: size * LINE_H,
        marginBottom: b.kind === 's' ? size * 0.8 : 0,
      }}
    >
      {lead}
      {styled && b.runs
        ? b.runs.map((r, i) => (
            <Text
              key={i}
              style={{
                fontWeight: r.b ? '700' : '400',
                fontStyle: r.i ? 'italic' : 'normal',
                fontSize: r.big ? size * 1.6 : size,
              }}
            >
              {r.t}
            </Text>
          ))
        : b.text}
    </Text>
  );
}

const PageBlock = memo(function PageBlock({
  block,
  f,
  theme,
  fontFamily,
  onToggleBar,
}: {
  block: Block;
  f: number;
  theme: Theme;
  fontFamily: string;
  onToggleBar: () => void;
}) {
  return <Pressable onPress={onToggleBar}>{renderBlockPure(block, f, theme, fontFamily)}</Pressable>;
});

const CHUNK = 512 * 1024;
const CACHE_V = 1;

export default function ReaderScreen() {
  const insets = useSafeAreaInsets();
  const { width: winW } = useWindowDimensions();
  const webRef = useRef<WebView<{}>>(null);
  const scraperRef = useRef<WebView<{}>>(null);
  const annasResolverRef = useRef<((results: SearchResult[]) => void) | null>(null);
  const [scraperUrl, setScraperUrl] = useState<string | null>(null);
  const listRef = useRef<FlatList<Block>>(null);
  const spreadRef = useRef<FlatList<number>>(null);
  const pagesRef = useRef<RawItem[][]>([]);
  const outlineRef = useRef<OutlineItem[]>([]);
  const epubRef = useRef<{ chunks: Array<EpubChunk | undefined>; toc: EpubTocEntry[] } | null>(null);
  const totalSrcRef = useRef(0);
  const totalPagesRef = useRef(0);
  const currentPageRef = useRef(0);
  // The scroll view starts drawing at anchorPage (so a saved page opens instantly, with no scrolling),
  // minus `prepended` earlier blocks that get added as the reader scrolls back up.
  const [anchorPage, setAnchorPage] = useState(0);
  const [prepended, setPrepended] = useState(0);
  const currentSrcRef = useRef(0);
  const curUriRef = useRef('');
  const loadedUriRef = useRef('');
  const [docTick, setDocTick] = useState(0);
  const [docLoading, setDocLoading] = useState(false);
  const slide = useRef(new Animated.Value(0)).current;

  const [fileName, setFileName] = useState<string | null>(null);
  const [book, setBook] = useState<Book | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(17);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [fitPage, setFitPage] = useState(true);
  const [themeKey, setThemeKey] = useState<ThemeKey>('paper');
  const [fontKey, setFontKey] = useState(READING_FONTS[0].key);
  const [fontsOpen, setFontsOpen] = useState(false);
  const [zlibOpen, setZlibOpen] = useState(false);
  const [barVisible, setBarVisible] = useState(true);
  const [curPage, setCurPage] = useState(0);
  const [curSrc, setCurSrc] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>('scroll');
  const [twoUp, setTwoUp] = useState(false);
  const [listSize, setListSize] = useState({ w: 0, h: 0 });
  const [menuMounted, setMenuMounted] = useState(false);
  const [panel, setPanel] = useState<null | 'library' | 'search'>(null);
  const [library, setLibrary] = useState<LibBook[]>([]);
  const [query, setQuery] = useState('');
  const [enabled, setEnabled] = useState<Record<SourceKey, boolean>>({
    ia: true, ol: true, gutenberg: true, commons: true, oapen: true, doab: true, google: true, wikisource: true, s2: false,
    libgen: true, annas: true, zlibrary: false, arxiv: false, nasa: false,
  });
  
  const [zUserId, setZUserId] = useState('');
  const [zUserKey, setZUserKey] = useState('');
  const [zSaved, setZSaved] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchNotes, setSearchNotes] = useState<string[]>([]);
  const [searchProgress, setSearchProgress] = useState({ done: 0, total: 0 });
  const searchIdRef = useRef(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [dl, setDl] = useState<Record<string, { pct: number; error?: string }>>({});
  const libRef = useRef<LibBook[]>([]);
  const libDir = (FileSystem.documentDirectory ?? '') + 'library/';
  // Saved reading positions, keyed by the book's file name (the folder path can change between app updates).
  type Bookmark = { page: number; src: number; at: number };
  const bookmarksFile = (FileSystem.documentDirectory ?? '') + 'bookmarks.json';
  const [bookmarks, setBookmarks] = useState<Record<string, Bookmark>>({});
  const bookmarksRef = useRef<Record<string, Bookmark>>({});
  const bookmarkKey = (uri: string) => uri.split('/').pop() || uri;
  const libKeys = useMemo(() => new Set(library.map((b) => b.key)), [library]);

  const theme = THEMES[themeKey];
  const readingFont = READING_FONTS.find((f) => f.key === fontKey) ?? READING_FONTS[0];
  const fontFamily = readingFont.family;
  const serif = readingFont.serif;
  const perView = twoUp ? 2 : 1;
  const origActive = viewMode === 'original' && !!book && book.kind === 'pdf' && !status;
  const showTopRow = barVisible || !book || viewMode === 'original';
  const anchorIdx =
    book && book.pages.length > 0 ? book.flatStart[Math.min(anchorPage, book.pages.length - 1)] ?? 0 : 0;
  const listStart = Math.max(0, anchorIdx - prepended);
  const listData = useMemo(() => (book ? book.flat.slice(listStart) : []), [book, listStart]);
  function jumpScrollTo(page: number) {
    setAnchorPage(page);
    setPrepended(0);
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }
  const drawerW = Math.min(380, winW * 0.86);

  const onViewable = useRef(
    ({ viewableItems }: { viewableItems: any[] }) => {
      const first = viewableItems.find((v) => v.item)?.item as Block | undefined;
      if (first) {
        currentPageRef.current = first.page;
        setCurPage(first.page);
      }
    }
  ).current;
  const viewConfig = useRef({ itemVisiblePercentThreshold: 10 }).current;


  useEffect(() => {
    if (!book) return;
    if (origActive) {
      if (book.kind === 'pdf' && loadedUriRef.current !== curUriRef.current) {
        if (!docLoading) {
          setDocLoading(true);
          sendToViewer(curUriRef.current, 'loadDoc').catch(() => {
            setDocLoading(false);
            setError('Could not open the original pages.');
          });
        }
        return;
      }
      const t = setTimeout(() => {
        const filter =
          themeKey === 'night' ? 'invert(0.92) hue-rotate(180deg)' : themeKey === 'sepia' ? 'sepia(0.35)' : 'none';
        const opts = {
          perRow: twoUp ? 2 : 1,
          page: currentSrcRef.current,
          links: book.links,
          theme: { bg: theme.bg, pageBg: themeKey === 'night' ? '#111' : '#fff', filter },
        };
        webRef.current?.injectJavaScript('showViewer(' + JSON.stringify(opts) + '); true;');
      }, 200);
      return () => clearTimeout(t);
    }
    webRef.current?.injectJavaScript('hideViewer(); true;');
  }, [origActive, twoUp, themeKey, book, docTick]);

  const spreads = useMemo(
    () =>
      book
        ? Array.from({ length: Math.ceil(book.pages.length / perView) }, (_, i) => i)
        : [],
    [book, perView]
  );

  function openMenu() {
    setMenuMounted(true);
    Animated.timing(slide, { toValue: 1, duration: 220, useNativeDriver: true }).start();
  }
  function closeMenu() {
    Animated.timing(slide, { toValue: 0, duration: 180, useNativeDriver: true }).start(({ finished }) => {
      if (finished) setMenuMounted(false);
    });
  }

  async function startReading(uri: string, title: string) {
    if (curUriRef.current && curUriRef.current !== uri) saveBookmark();
    const isEpub = /\.epub$/i.test(uri);
    setError(null);
    setFileName(title);
    setBook(null);
    setBarVisible(true);
    setCurPage(0);
    setCurSrc(0);
    currentPageRef.current = 0;
    currentSrcRef.current = 0;
    const bm = bookmarksRef.current[bookmarkKey(uri)];
    if (bm) {
      currentPageRef.current = bm.page;
      currentSrcRef.current = bm.src;
      setCurPage(bm.page);
      setCurSrc(bm.src);
    }
    setAnchorPage(bm ? bm.page : 0);
    setPrepended(0);
    pagesRef.current = [];
    outlineRef.current = [];
    totalSrcRef.current = 0;
    epubRef.current = null;
    if (isEpub) setViewMode((m) => (m === 'original' ? 'scroll' : m));
    curUriRef.current = uri;
    loadedUriRef.current = '';

    try {
      const cacheUri = uri + '.v' + CACHE_V + '.json';
      const info = await FileSystem.getInfoAsync(cacheUri);
      if (info.exists) {
        const cached = JSON.parse(await FileSystem.readAsStringAsync(cacheUri)) as Book;
        if (cached && Array.isArray(cached.pages) && cached.pages.length > 0) {
          totalPagesRef.current = cached.pages.length;
          totalSrcRef.current = cached.kind === 'pdf' ? cached.pageOfSrc.length : 0;
          setBook(cached);
          setDocTick((n) => n + 1);
          return;
        }
      }
    } catch (e) {
      // fall through to a normal read
    }

    setBook({ ...LOADING_BOOK, kind: isEpub ? 'epub' : 'pdf' });
    setStatus('Reading file...');
    try {
      await sendToViewer(uri, isEpub ? 'extractEpub' : 'extract');
    } catch (e) {
      setStatus(null);
      setBook(null);
      setError('Could not read that file. Try a different PDF or EPUB.');
    }
  }

  async function sendToViewer(uri: string, fn: string) {
    const b64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' });
    webRef.current?.injectJavaScript(`window.__pdfChunks=[];window.__pdfTotal=${b64.length};true;`);
    for (let i = 0; i < b64.length; i += CHUNK) {
      const part = b64.slice(i, i + CHUNK);
      webRef.current?.injectJavaScript(`window.__pdfChunks.push(${JSON.stringify(part)});true;`);
      await new Promise((r) => setTimeout(r, 0));
    }
    webRef.current?.injectJavaScript(`${fn}(window.__pdfChunks.join(''));window.__pdfChunks=null;true;`);
  }

  function saveBookCache(b: Book) {
    const uri = curUriRef.current;
    if (!uri) return;
    FileSystem.writeAsStringAsync(uri + '.v' + CACHE_V + '.json', JSON.stringify(b)).catch(() => {});
  }

  async function loadLibrary() {
    try {
      await FileSystem.makeDirectoryAsync(libDir, { intermediates: true });
      const info = await FileSystem.getInfoAsync(libDir + 'index.json');
      if (info.exists) {
        const list = JSON.parse(await FileSystem.readAsStringAsync(libDir + 'index.json'));
        if (Array.isArray(list)) {
          libRef.current = list;
          setLibrary(list);
        }
      }
    } catch (e) {
      // start with an empty library
    }
  }

  async function saveLibrary(list: LibBook[]) {
    libRef.current = list;
    setLibrary(list);
    try {
      await FileSystem.writeAsStringAsync(libDir + 'index.json', JSON.stringify(list));
    } catch (e) {
      // the list is still kept for this session
    }
  }

  useEffect(() => {
    loadLibrary();
    FileSystem.readAsStringAsync(bookmarksFile)
      .then((t) => {
        const saved = JSON.parse(t);
        if (saved && typeof saved === 'object') {
          bookmarksRef.current = saved;
          setBookmarks(saved);
        }
      })
      .catch(() => {
        // no bookmarks yet
      });
  }, []);

  // Remember where the open book is, so it reopens at the same page.
  function saveBookmark() {
    const uri = curUriRef.current;
    if (!uri || !book || book.pages.length === 0) return;
    const next = {
      ...bookmarksRef.current,
      [bookmarkKey(uri)]: { page: currentPageRef.current, src: currentSrcRef.current, at: Date.now() },
    };
    bookmarksRef.current = next;
    setBookmarks(next);
    FileSystem.writeAsStringAsync(bookmarksFile, JSON.stringify(next)).catch(() => {});
  }

  // Close the current book (saving its page) and go back to the start screen.
  function goHome() {
    saveBookmark();
    closeMenu();
    setPanel(null);
    setBook(null);
    setFileName(null);
    setStatus(null);
    setError(null);
    setDocLoading(false);
    curUriRef.current = '';
    loadedUriRef.current = '';
  }

  async function pickPdf() {
    setError(null);
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'application/epub+zip'],
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    closeMenu();
    setPanel(null);
    setExpanded(null);
    setDl({});

    const file = result.assets[0];
    const title = cleanTitle(file.name);
    const key = 'file:' + title + ':' + (file.size ?? 0);
    let uri = file.uri;
    const ext = /\.epub$/i.test(file.name) ? '.epub' : '.pdf';
    try {
      const existing = libRef.current.find((b) => b.key === key);
      if (existing) {
        uri = libDir + existing.file;
      } else {
        await FileSystem.makeDirectoryAsync(libDir, { intermediates: true });
        const id = String(Date.now());
        await FileSystem.copyAsync({ from: file.uri, to: libDir + id + ext });
        uri = libDir + id + ext;
        await saveLibrary([
          { id, key, title, author: '', file: id + ext, source: 'From this phone', added: Date.now() },
          ...libRef.current,
        ]);
      }
    } catch (e) {
      uri = file.uri;
    }
    startReading(uri, title);
  }

  function openLibraryBook(b: LibBook) {
    setPanel(null);
    setExpanded(null);
    setDl({});
    startReading(libDir + b.file, b.title);
  }

  function deleteLibraryBook(b: LibBook) {
    Alert.alert('Delete this book?', b.title, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await FileSystem.deleteAsync(libDir + b.file, { idempotent: true });
            await FileSystem.deleteAsync(libDir + b.file + '.v' + CACHE_V + '.json', { idempotent: true });
          } catch (e) {
            // already gone
          }
          saveLibrary(libRef.current.filter((x) => x.id !== b.id));
        },
      },
    ]);
  }

  async function runSearch() {
    const q = query.trim();
    const active = SOURCES.filter((src) => enabled[src.key]);
    if (!q || searching || active.length === 0) return;
    Keyboard.dismiss();
    setSearching(true);
    setSearched(true);
    setResults([]);
    setSearchNotes([]);
    setExpanded(null);
    setDl({});
    const id = ++searchIdRef.current;
    const lists: SearchResult[][] = active.map(() => []);
    const notes: Array<string | null> = active.map(() => null);
    const counts: string[] = active.map((s) => s.label + '=...');
    let done = 0;
    setSearchProgress({ done: 0, total: active.length });
    await Promise.all(
      active.map(async (src, i) => {
        try {
          lists[i] = await searchSource(src.key, q, setScraperUrl, annasResolverRef);
          if (lists[i].length === 0) notes[i] = src.label + ': no results';
          counts[i] = src.label + '=' + lists[i].length;
        } catch (e) {
          notes[i] = src.label + ": couldn't be reached";
          counts[i] = src.label + '=ERR ' + (e instanceof Error ? e.message : String(e));
        }
        done++;
        if (searchIdRef.current !== id) return;
        setResults(mergeResults(lists, q));
        setSearchProgress({ done, total: active.length });
      })
    );
    if (searchIdRef.current !== id) return;
    const merged = mergeResults(lists, q);
    console.log('[search] q=', JSON.stringify(q));
    console.log('[search] per-source=', counts);
    console.log('[search] merged=', merged.length);
    setResults(merged);
    setSearchNotes(notes.filter((n): n is string => !!n));
    setSearching(false);
  }

  async function downloadBook(r: SearchResult) {
    const cur = dl[r.key];
    if (cur && !cur.error && cur.pct < 100) return;
    const ext = r.format === 'epub' ? '.epub' : '.pdf';
    setDl((d) => ({ ...d, [r.key]: { pct: 0 } }));

    if (r.source === 'zlibrary' && zlibAuth) {
      let dest = '';
      try {
        const { url } = await r.getUrl();
        if (!allowedUrl(url)) throw new Error('Unexpected download address.');
        await FileSystem.makeDirectoryAsync(libDir, { intermediates: true });
        const id = String(Date.now());
        dest = libDir + id + ext;
        setDl((d) => ({ ...d, [r.key]: { pct: 30 } }));
        const resp = await fetch(url, {
          headers: {
            'remix-userid': zlibAuth.userid,
            'remix-userkey': zlibAuth.userkey,
          },
        });
        if (!resp.ok) throw new Error('Z-Library returned HTTP ' + resp.status + '.');
        const buf = await resp.arrayBuffer();
        if (buf.byteLength < 8) throw new Error('The file was empty.');
        const bytes = new Uint8Array(buf);
        const head = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
        const okHead = r.format === 'epub' ? head.startsWith('PK') : head.startsWith('%PDF');
        if (!okHead) throw new Error('Z-Library sent something that is not a ' + (r.format === 'epub' ? 'EPUB' : 'PDF') + '.');
        let b64 = '';
        const CH = 0x8000;
        for (let i = 0; i < bytes.length; i += CH) {
          b64 += String.fromCharCode.apply(null, bytes.subarray(i, i + CH) as unknown as number[]);
        }
        b64 = btoa(b64);
        await FileSystem.writeAsStringAsync(dest, b64, { encoding: 'base64' });
        const src = SOURCES.find((x) => x.key === r.source);
        await saveLibrary([
          { id, key: r.key, title: r.title, author: r.author, file: id + ext, source: src ? src.label : '', added: Date.now() },
          ...libRef.current,
        ]);
        setDl((d) => ({ ...d, [r.key]: { pct: 100 } }));
      } catch (e) {
        if (dest) {
          try { await FileSystem.deleteAsync(dest, { idempotent: true }); } catch {}
        }
        const msg = e instanceof Error ? e.message : String(e);
        setDl((d) => ({ ...d, [r.key]: { pct: 0, error: msg } }));
      }
      return;
    }
    
    if (r.source === 'annas') {
      const baseUrl = r.detail[0].match(/annas-archive\.\w+/i)?.[0] ?? 'https://annas-archive.is';
      const id = r.key.split(':')[1];
      // Fetch metadata (format/year/cover) from the detail page — works today.
      try {
        const meta = await fetchAnnasMetadata(id, baseUrl);
        if (meta.format && meta.format !== 'unknown') r.format = meta.format === 'EPUB' ? 'epub' : 'pdf';
        if (meta.cover) r.cover = meta.cover;
        if (meta.year) r.year = String(meta.year);
      } catch {
        /* ignore metadata fetch */
      }
      // Direct delivery is currently account-gated; open the detail page so the
      // WebView can render the real download button once file delivery is finalized.
      const url = `${baseUrl}/books/${id}`;
      Linking.openURL(url);
      setDl((d) => ({ ...d, [r.key]: { pct: 100 } }));
      return;
    }

    let dest = '';
    try {
      const { url, size } = await r.getUrl();
      if (!(r.anyHost ? /^https:\/\/[^\s]+$/i.test(url) : allowedUrl(url))) throw new Error('Unexpected download address.');

      await FileSystem.makeDirectoryAsync(libDir, { intermediates: true });
      const id = String(Date.now());
      dest = libDir + id + ext;
      const task = FileSystem.createDownloadResumable(url, dest, {}, (p) => {
        const total = p.totalBytesExpectedToWrite > 0 ? p.totalBytesExpectedToWrite : size ?? 0;
        if (total > 0) {
          const pct = Math.min(99, Math.round((p.totalBytesWritten / total) * 100));
          setDl((d) => ({ ...d, [r.key]: { pct } }));
        }
      });
      const res = await task.downloadAsync();
      if (!res || res.status !== 200) {
        throw new Error('The site did not send the file (error ' + (res ? res.status : '?') + ').');
      }

      // Check the first bytes of the saved file: base64 of "%PDF" starts "JVBER", of a zip/EPUB "UEsD".
      const head = await FileSystem.readAsStringAsync(dest, { encoding: 'base64', position: 0, length: 6 });
      const okHead = r.format === 'epub' ? head.startsWith('UEsD') : head.startsWith('JVBER');
      if (!okHead) throw new Error(r.format === 'epub' ? 'The site sent something that is not an EPUB.' : 'The site sent something that is not a PDF.');

      const src = SOURCES.find((x) => x.key === r.source);
      await saveLibrary([
        { id, key: r.key, title: r.title, author: r.author, file: id + ext, source: src ? src.label : '', added: Date.now() },
        ...libRef.current,
      ]);
      setDl((d) => ({ ...d, [r.key]: { pct: 100 } }));
    } catch (e) {
      if (dest) {
        try {
          await FileSystem.deleteAsync(dest, { idempotent: true });
        } catch (e2) {
          // nothing to clean up
        }
      }
      const msg = e instanceof Error ? e.message : String(e);
      setDl((d) => ({ ...d, [r.key]: { pct: 0, error: msg } }));
    }
  }

  function finishBook() {
    try {
      totalSrcRef.current = pagesRef.current.length;
      const b = buildBook(pagesRef.current, outlineRef.current);
      if (b.pages.length === 0) {
        setBook(null);
        setError('No text found. This may be a scanned PDF, which needs OCR.');
      } else {
        totalPagesRef.current = b.pages.length;
        setBook(b);
        loadedUriRef.current = curUriRef.current;
        saveBookCache(b);
      }
    } catch (e) {
      setBook(null);
      setError('Could not process this book: ' + String(e));
    }
    setStatus(null);
  }

  function finishEpub() {
    try {
      const st = epubRef.current;
      const b = buildEpubBook(st ? st.chunks : [], st ? st.toc : []);
      if (b.pages.length === 0) {
        setBook(null);
        setError('No readable text was found in this EPUB. It may be copy-protected.');
      } else {
        totalPagesRef.current = b.pages.length;
        totalSrcRef.current = 0;
        setBook(b);
        saveBookCache(b);
      }
    } catch (e) {
      setBook(null);
      setError('Could not process this book: ' + String(e));
    }
    epubRef.current = null;
    setStatus(null);
  }

  function onMessage(event: WebViewMessageEvent) {
    const msg = JSON.parse(event.nativeEvent.data);
    if (msg.type === 'outline') {
      outlineRef.current = msg.items;
      totalSrcRef.current = msg.total ?? totalSrcRef.current;
    } else if (msg.type === 'page') {
      pagesRef.current[msg.page - 1] = msg.items;
      totalSrcRef.current = msg.total ?? totalSrcRef.current;
      if (msg.page % 8 === 0 || msg.page === msg.total) setStatus('Extracting page ' + msg.page + ' of ' + msg.total);
    } else if (msg.type === 'done') {
      setStatus('Building contents...');
      setTimeout(finishBook, 30);
    } else if (msg.type === 'epubStart') {
      epubRef.current = { chunks: [], toc: [] };
      setStatus('Reading book...');
    } else if (msg.type === 'epubChunk') {
      if (epubRef.current) epubRef.current.chunks[msg.file] = { file: msg.file, blocks: msg.blocks, ids: msg.ids };
      if (msg.file % 3 === 0 || msg.file + 1 === msg.total) setStatus('Reading chapter ' + (msg.file + 1) + ' of ' + msg.total);
    } else if (msg.type === 'epubToc') {
      if (epubRef.current) epubRef.current.toc = msg.items;
    } else if (msg.type === 'epubDone') {
      setStatus('Building pages...');
      setTimeout(finishEpub, 30);
    } else if (msg.type === 'docReady') {
      loadedUriRef.current = curUriRef.current;
      setDocLoading(false);
      setDocTick((n) => n + 1);
    } else if (msg.type === 'origPage') {
      currentSrcRef.current = msg.page;
      setCurSrc(msg.page);
    } else if (msg.type === 'error') {
      setStatus(null);
      setDocLoading(false);
      if (loadedUriRef.current !== curUriRef.current) setBook(null);
      setError('Extraction failed: ' + msg.message);
    }
  }

  function goToPage(target: number | null) {
    if (target === null || !book) return;
    const page = Math.max(0, Math.min(target, book.pages.length - 1));
    currentPageRef.current = page;
    setCurPage(page);
    if (viewMode === 'scroll') {
      jumpScrollTo(page);
    } else {
      spreadRef.current?.scrollToIndex({ index: Math.floor(page / perView), animated: false });
    }
  }

  function tocEnabled(item: TocItem): boolean {
    if (item.isLabel) return false;
    return viewMode === 'original' ? item.src !== null : item.target !== null;
  }

  function goToToc(item: TocItem) {
    if (!book || !tocEnabled(item)) return;
    if (viewMode === 'original') {
      currentSrcRef.current = item.src as number;
      setCurSrc(item.src as number);
      webRef.current?.injectJavaScript('gotoPage(' + item.src + '); true;');
    } else {
      goToPage(item.target);
    }
    closeMenu();
  }

  function chooseMode(m: ViewMode) {
    if (m === viewMode) return;
    if (book && book.pages.length > 0) {
      if (viewMode === 'original') {
        const p = Math.min(book.pageOfSrc[currentSrcRef.current] ?? 0, book.pages.length - 1);
        currentPageRef.current = p;
        setCurPage(p);
      } else if (m === 'original') {
        const s = book.srcOf[currentPageRef.current] ?? 0;
        currentSrcRef.current = s;
        setCurSrc(s);
      }
    }
    if (m === 'scroll') {
      setAnchorPage(currentPageRef.current);
      setPrepended(0);
    }
    setViewMode(m);
    closeMenu();
  }

  // === ZLIB UI === Save the Z-Library cookie pair for this session.
  function applyZlibAuth() {
    const uid = zUserId.trim();
    const key = zUserKey.trim();
    if (!uid || !key) {
      Alert.alert('Z-Library', 'Enter both the remix-userid and remix-userkey cookies.');
      return;
    }
    setZlibAuth(uid, key);
    setZSaved(true);
    Alert.alert('Z-Library', 'Credentials saved for this session. Turn on the Z-Library chip to search.');
  }

  const toggleBar = useRef(() => setBarVisible((v) => !v)).current;

  function renderTocRows() {
    if (!book) return null;
    return book.toc.map((item, i) => {
      const enabled = tocEnabled(item);
      return (
        <Pressable
          key={i}
          disabled={!enabled}
          onPress={() => goToToc(item)}
          style={({ pressed }) => [
            styles.tocRow,
            {
              borderBottomColor: theme.muted + '44',
              paddingLeft: item.level * 18,
              opacity: pressed ? 0.5 : 1,
            },
          ]}
        >
          <Text
            style={{
              color: enabled ? theme.text : theme.muted,
              fontFamily,
              fontSize: item.level === 0 ? 17 : 15,
              fontWeight: item.isLabel ? '700' : item.level === 0 ? '600' : '400',
              lineHeight: 23,
            }}
          >
            {item.title}
          </Text>
        </Pressable>
      );
    });
  }

  function renderPageCell(pageIndex: number, slot: number) {
    const page = book?.pages[pageIndex];
    const base = perView === 2 ? Math.round(fontSize * 0.85) : fontSize;
    const padX = perView === 2 ? 14 : 20;
    const f =
      fitPage && page && listSize.h > 0
        ? fitFont(page.blocks, listSize.w / perView - padX * 2 - 1, listSize.h - 31 - 30 - 8, base, serif)
        : base;
    return (
      <View
        key={slot}
        style={[
          styles.cell,
          slot > 0 && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.muted + '88' },
        ]}
      >
        {page && (
          <>
            <ScrollView
              style={styles.cellScroll}
              contentContainerStyle={{
                paddingHorizontal: perView === 2 ? 14 : 20,
                paddingTop: 18,
                paddingBottom: 12,
              }}
              showsVerticalScrollIndicator={false}
            >
              <Pressable onPress={toggleBar}>
                {page.blocks.map((b, i) => (
                  <View key={i}>{renderBlockPure(b, f, theme, fontFamily)}</View>
                ))}
              </Pressable>
            </ScrollView>
            <Text style={[styles.cellLabel, { color: theme.muted }]}>{page.label}</Text>
          </>
        )}
      </View>
    );
  }

  function renderResult(r: SearchResult) {
    const st = dl[r.key];
    const inLib = libKeys.has(r.key);
    const open = expanded === r.key;
    const busy = !!st && !st.error && st.pct < 100 && !inLib;
    const src = SOURCES.find((x) => x.key === r.source);
    const line = [src ? src.label : '', r.format === 'epub' ? 'EPUB' : 'PDF', r.year, r.pages ? r.pages + ' pages' : '', r.size ? formatSize(r.size) : '']
      .filter(Boolean)
      .join(' · ');
    return (
      <View style={[styles.card, { borderColor: theme.muted + '55', backgroundColor: theme.bar }]}>
        <View style={styles.cardTop}>
          {r.cover ? (
            <Image source={{ uri: r.cover }} style={[styles.cover, { backgroundColor: theme.bg }]} resizeMode="cover" />
          ) : (
            <View style={[styles.cover, { backgroundColor: theme.bg }]} />
          )}
          <View style={{ flex: 1 }}>
            <Text numberOfLines={open ? 6 : 2} style={{ color: theme.text, fontFamily, fontSize: 16, fontWeight: '700' }}>
              {r.title}
            </Text>
            {!!r.author && (
              <Text numberOfLines={open ? 4 : 1} style={{ color: theme.text, fontSize: 14, marginTop: 2 }}>
                {r.author}
              </Text>
            )}
            <Text style={{ color: theme.muted, fontSize: 12, marginTop: 4 }}>{line}</Text>
            {!open && !!r.description && (
              <Text numberOfLines={2} style={{ color: theme.muted, fontSize: 13, marginTop: 4 }}>
                {r.description}
              </Text>
            )}
          </View>
        </View>
        {open && (
          <View style={styles.preview}>
            <Text style={{ color: theme.text, fontSize: 14, lineHeight: 20 }}>
              {r.description || 'No description is available from this source.'}
            </Text>
            {r.detail.map((d, i) => (
              <Text key={i} style={{ color: theme.muted, fontSize: 13, marginTop: 6 }}>
                {d}
              </Text>
            ))}
            {!!r.size && r.size > 40e6 && (
              <Text style={{ color: theme.muted, fontSize: 13, marginTop: 6 }}>
                This is a large file, so it may take a while to download and open.
              </Text>
            )}
          </View>
        )}
        <View style={styles.cardButtons}>
          <Pressable onPress={() => setExpanded(open ? null : r.key)} style={[styles.smallBtn, { borderColor: theme.muted + '99' }]}>
            <Text style={{ color: theme.text, fontWeight: '600', fontSize: 14 }}>{open ? 'Hide preview' : 'Preview'}</Text>
          </Pressable>
          {inLib ? (
            <Pressable
              onPress={() => {
                const b = library.find((x) => x.key === r.key);
                if (b) {
                  setExpanded(null);
                  setDl({});
                  openLibraryBook(b);
                }
              }}
              style={[styles.smallBtn, { backgroundColor: theme.text, borderColor: theme.text }]}
            >
              <Text style={{ color: theme.bg, fontWeight: '700', fontSize: 14 }}>In library · Open</Text>
            </Pressable>
          ) : (
            <Pressable
              disabled={busy}
              onPress={() => downloadBook(r)}
              style={[styles.smallBtn, { backgroundColor: theme.text, borderColor: theme.text, opacity: busy ? 0.7 : 1 }]}
            >
              <Text style={{ color: theme.bg, fontWeight: '700', fontSize: 14 }}>
                {busy ? 'Downloading ' + st.pct + '%' : st && st.error ? 'Retry' : 'Download'}
              </Text>
            </Pressable>
          )}
        </View>
        {!!st && !!st.error && <Text style={{ color: '#C0392B', fontSize: 13, marginTop: 8 }}>{st.error}</Text>}
      </View>
    );
  }

  function wideButton(label: string, onPress: () => void, primary = false) {
    return (
      <Pressable
        key={label}
        onPress={onPress}
        style={[
          styles.openButton,
          { marginBottom: 10, borderWidth: 1, borderColor: primary ? theme.text : theme.muted + '66' },
          primary ? { backgroundColor: theme.text } : { backgroundColor: theme.bar },
        ]}
      >
        <Text style={{ color: primary ? theme.bg : theme.text, fontWeight: '700', fontSize: 16 }}>{label}</Text>
      </Pressable>
    );
  }

  function disclosure(label: string, value: string, open: boolean, onPress: () => void) {
    return (
      <Pressable
        onPress={onPress}
        style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 14, borderRadius: 10, backgroundColor: theme.bar, borderWidth: 1, borderColor: theme.muted + '44' }}
      >
        <Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>{label}</Text>
        <Text style={{ color: theme.muted, fontSize: 15 }}>{value + '  ' + (open ? '⌃' : '⌄')}</Text>
      </Pressable>
    );
  }

  function segmented<T extends string>(options: Array<{ key: T; label: string }>, value: T, onChange: (k: T) => void) {
    return (
      <View style={{ flexDirection: 'row', borderRadius: 10, padding: 3, backgroundColor: theme.bar, borderWidth: 1, borderColor: theme.muted + '44' }}>
        {options.map((o) => {
          const on = o.key === value;
          return (
            <Pressable
              key={o.key}
              onPress={() => onChange(o.key)}
              style={{ flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 8, backgroundColor: on ? theme.text : 'transparent' }}
            >
              <Text style={{ color: on ? theme.bg : theme.text, fontWeight: '600', fontSize: 14 }}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  function chip(label: string, active: boolean, onPress: () => void) {
    return (
      <Pressable
        key={label}
        onPress={onPress}
        style={[
          styles.chip,
          { borderColor: theme.muted + '99' },
          active && { backgroundColor: theme.text, borderColor: theme.text },
        ]}
      >
        <Text style={{ color: active ? theme.bg : theme.text, fontWeight: '600', fontSize: 14 }}>{label}</Text>
      </Pressable>
    );
  }

  const progress = !book
    ? 0
    : viewMode === 'original'
    ? curSrc / Math.max(1, totalSrcRef.current)
    : curPage / Math.max(1, book.pages.length);
  const counter = !book
    ? ''
    : viewMode === 'original'
    ? curSrc + 1 + ' / ' + totalSrcRef.current
    : book.pages[curPage]?.label ?? '';

    return (
    <View style={[styles.screen, { backgroundColor: theme.bg, paddingTop: insets.top }]}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* HIDDEN WEBVIEW FOR ANNA'S ARCHIVE */}
      {scraperUrl && (
        <WebView
          ref={scraperRef}
          source={{ uri: scraperUrl }}
          style={{ width: 0, height: 0, opacity: 0, position: 'absolute' }}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          onLoadEnd={() => {
            // Poll every 2 seconds for up to 15 seconds to check if results are ready
            const interval = setInterval(() => {
              const script = `
                (function() {
                  if (!document.body || document.body.innerText.includes('Checking your browser')) return;
                  
                  const results = [];
                  const seen = new Set();
                  const anchors = document.querySelectorAll('a[href^="/md5/"]');
                  
                  anchors.forEach(anchor => {
                    const href = anchor.getAttribute('href');
                    const md5Match = href.match(/\\/md5\\/([a-f0-9]{32})/i);
                    if (!md5Match) return;
                    
                    const md5 = md5Match[1].toLowerCase();
                    if (seen.has(md5)) return;
                    
                    const linkText = anchor.textContent.trim();
                    if (!linkText || linkText.toLowerCase() === 'save') return;
                    
                    let title = linkText.substring(0, 200);
                    let author = '';
                    
                    const container = anchor.closest('div');
                    if (container) {
                      const h3 = container.querySelector('h3');
                      if (h3) title = h3.textContent.trim();
                      
                      const authorDiv = container.querySelector('.text-sm.text-gray-500');
                      if (authorDiv) author = authorDiv.textContent.trim();
                    }
                    
                    const contextText = (container ? container.textContent : '').trim();
                    const formatMatch = contextText.match(/\\b(pdf|epub|mobi|azw3)\\b/i);
                    const format = formatMatch ? formatMatch[1].toLowerCase() : 'pdf';
                    
                    const sizeMatch = contextText.match(/(\\d+(?:\\.\\d+)?)\\s*(MB|KB|GB)/i);
                    let size = null;
                    if (sizeMatch) {
                      const n = parseFloat(sizeMatch[1]);
                      const unit = sizeMatch[2].toUpperCase();
                      if (unit === 'GB') size = n * 1e9;
                      else if (unit === 'MB') size = n * 1e6;
                      else if (unit === 'KB') size = n * 1e3;
                    }
                    
                    seen.add(md5);
                    results.push({
                      key: 'annas:' + md5,
                      source: 'annas',
                      format: format,
                      title: title,
                      author: author,
                      year: '',
                      description: '',
                      cover: null,
                      pages: null,
                      size: size,
                      detail: ["Anna's Archive MD5: " + md5],
                    });
                  });
                  
                  if (results.length > 0) {
                    window.ReactNativeWebView.postMessage(JSON.stringify({
                      type: 'annas-results',
                      results: results
                    }));
                  }
                })();
              `;
              scraperRef.current?.injectJavaScript(script);
            }, 2000);

            setTimeout(() => clearInterval(interval), 15000);
          }}
          onMessage={(event: WebViewMessageEvent) => {
            try {
              const data = JSON.parse(event.nativeEvent.data);
              if (data.type === 'annas-results' && annasResolverRef.current) {
                annasResolverRef.current(data.results);
                annasResolverRef.current = null;
                setScraperUrl(null); // Unmount WebView
              }
            } catch (e) {}
          }}
        />
      )}

      {showTopRow && (
        <View style={styles.topRow}>
          <Pressable onPress={openMenu} hitSlop={10} style={styles.menuButton} accessibilityRole="button" accessibilityLabel="Open menu">
            <View style={[styles.menuLine, { backgroundColor: theme.text }]} />
            <View style={[styles.menuLine, { backgroundColor: theme.text }]} />
            <View style={[styles.menuLine, { backgroundColor: theme.text }]} />
          </Pressable>
          <Text numberOfLines={1} style={[styles.topTitle, { color: theme.muted }]}>{fileName ?? ''}</Text>
          <Text style={[styles.topCounter, { color: theme.muted }]}>{counter}</Text>
        </View>
      )}
      {showTopRow && book && (
        <View style={{ height: 4, width: '100%', backgroundColor: theme.muted, opacity: 0.3 }}>
          <View style={{ height: 4, width: `${progress * 100}%`, backgroundColor: theme.text }} />
        </View>
      )}


      <View pointerEvents={origActive ? 'auto' : 'none'} style={origActive ? styles.viewerFull : styles.hiddenWrap}>
        <WebView<{}>
          ref={webRef}
          source={{ html: VIEWER_HTML }}
          originWhitelist={['*']}
          onMessage={onMessage}
          style={origActive ? styles.webFull : styles.hiddenWeb}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
        />
      </View>

      {docLoading && origActive && (
        <View style={[styles.center, { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }]} pointerEvents="none">
          <ActivityIndicator color={theme.muted} />
          <Text style={[styles.hint, { color: theme.muted }]}>Loading original pages...</Text>
        </View>
      )}

      {!panel && status && (
        <View style={styles.center}>
          <ActivityIndicator color={theme.muted} />
          <Text style={[styles.hint, { color: theme.muted }]}>{status}</Text>
        </View>
      )}

      {!panel && !status && error && (
        <View style={styles.center}>
          <Text style={[styles.hint, { color: theme.muted }]}>{error}</Text>
        </View>
      )}

      {!panel && !status && !error && !book && (
        <View style={[styles.center, { alignItems: 'stretch', justifyContent: 'center', gap: 0 }]}>
          <Text style={{ color: theme.text, fontSize: 30, fontWeight: '700', textAlign: 'center', marginBottom: 6 }}>Book Reader</Text>
          <Text style={[styles.hint, { color: theme.muted, marginBottom: 28 }]}>Open a PDF or EPUB, or find a free book.</Text>
          {wideButton('Open a file', pickPdf, true)}
          {wideButton('Library', () => setPanel('library'))}
          {wideButton('Find books', () => setPanel('search'))}
          <Text style={[styles.sectionLabel, { color: theme.muted, marginTop: 28 }]}>RECENT</Text>
          {library.length === 0 ? (
            <Text style={{ color: theme.muted, fontSize: 15 }}>Books you open or download will appear here.</Text>
          ) : (
            library
              .slice()
              .sort((a, b) => (bookmarks[b.file]?.at ?? b.added) - (bookmarks[a.file]?.at ?? a.added))
              .slice(0, 3)
              .map((b) => {
                const bm = bookmarks[b.file];
                const sub = [b.author, bm ? 'Continue at page ' + (bm.page + 1) : ''].filter(Boolean).join(' · ');
                return (
                  <Pressable key={b.id} onPress={() => openLibraryBook(b)} style={{ paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: theme.muted + '66' }}>
                    <Text numberOfLines={1} style={{ color: theme.text, fontSize: 16, fontWeight: '600' }}>{b.title}</Text>
                    {!!sub && <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 13 }}>{sub}</Text>}
                  </Pressable>
                );
              })
          )}
        </View>
      )}

      {!status && book && viewMode === 'scroll' && (
        <FlatList
          ref={listRef}
          style={styles.list}
          data={listData}
          extraData={fontSize + themeKey + fontKey}
          keyExtractor={(_, i) => String(listStart + i)}
          initialNumToRender={12}
          maxToRenderPerBatch={20}
          windowSize={11}
          removeClippedSubviews
          updateCellsBatchingPeriod={30}
          // Add earlier blocks above while keeping the visible text where it is.
          maintainVisibleContentPosition={listStart > 0 ? { minIndexForVisible: 0 } : undefined}
          // (web has no maintainVisibleContentPosition, so it would keep prepending from the top)
          onStartReached={Platform.OS === 'web' ? undefined : () => {
            if (listStart > 0) setPrepended((n) => n + 150);
          }}
          onStartReachedThreshold={1.5}
          contentContainerStyle={styles.page}
          onViewableItemsChanged={onViewable}
          viewabilityConfig={viewConfig}
          onScrollToIndexFailed={(info) => {
            listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
            setTimeout(() => {
              listRef.current?.scrollToIndex({ index: info.index, animated: false });
            }, 150);
          }}
          ListHeaderComponent={
            listStart > 0 ? undefined : <View>
              {fileName && <Text style={[styles.title, { color: theme.text, fontFamily }]}>{fileName}</Text>}
              {book.note && <Text style={[styles.note, { color: theme.muted }]}>{book.note}</Text>}
              {book.toc.length > 0 && (
                <View style={styles.toc}>
                  <Text style={[styles.tocHeading, { color: theme.text, fontFamily }]}>Contents</Text>
                  {renderTocRows()}
                </View>
              )}
            </View>
          }
          renderItem={({ item }) => (
            <PageBlock block={item} f={fontSize} theme={theme} fontFamily={fontFamily} onToggleBar={toggleBar} />
          )}
        />
      )}

      {!status && book && viewMode === 'pages' && (
        <View
          style={styles.list}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (width !== listSize.w || height !== listSize.h) setListSize({ w: width, h: height });
          }}
        >
          {listSize.w > 0 && listSize.h > 0 && (
            <FlatList
              ref={spreadRef}
              key={perView + '-' + listSize.w}
              horizontal
              pagingEnabled
              data={spreads}
              extraData={fontSize + themeKey + fontKey + perView + listSize.h + fitPage}
              keyExtractor={(s) => String(s)}
              getItemLayout={(_, index) => ({ length: listSize.w, offset: listSize.w * index, index })}
              initialScrollIndex={Math.min(
                Math.floor(currentPageRef.current / perView),
                Math.max(0, spreads.length - 1)
              )}
              initialNumToRender={1}
              maxToRenderPerBatch={1}
              windowSize={3}
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={(e) => {
                const idx = Math.round(e.nativeEvent.contentOffset.x / listSize.w);
                const page = idx * perView;
                currentPageRef.current = page;
                setCurPage(page);
              }}
              renderItem={({ item: s }) => (
                <View style={{ width: listSize.w, height: listSize.h, flexDirection: 'row' }}>
                  {Array.from({ length: perView }, (_, k) => renderPageCell(s * perView + k, k))}
                </View>
              )}
            />
          )}
        </View>
      )}

      {book && !status && (
        <View
          pointerEvents="none"
          style={styles.progressTrack}
          accessibilityRole="progressbar"
          accessibilityValue={{ now: Math.round(progress * 100), min: 0, max: 100 }}
        >
          <View style={[styles.progressFill, { backgroundColor: theme.muted, width: `${Math.round(progress * 100)}%` }]} />
        </View>
      )}

      {panel === 'library' && (
        <View style={[styles.panel, { backgroundColor: theme.bg, paddingTop: insets.top, justifyContent: 'flex-start' }]}>
          <View style={styles.panelHeader}>
            <Pressable onPress={() => setPanel(null)} hitSlop={10}>
              <Text style={[styles.panelBack, { color: theme.text }]}>‹ Back</Text>
            </Pressable>
            <Text style={[styles.panelTitle, { color: theme.text }]}>Library</Text>
            <Pressable onPress={() => setPanel('search')} hitSlop={10}>
              <Text style={[styles.panelBack, { color: theme.text }]}>Find books</Text>
            </Pressable>
          </View>
          {library.length === 0 ? (
            <View style={styles.center}>
              <Text style={[styles.hint, { color: theme.muted }]}>
                Your library is empty. Books you open from your phone or download here are saved in it.
              </Text>
            </View>
          ) : (
            <FlatList
              data={library}
              keyExtractor={(b) => b.id}
              contentContainerStyle={{ padding: 12, paddingBottom: 40 }}
              renderItem={({ item: b }) => (
                <View style={[styles.card, { borderColor: theme.muted + '55', backgroundColor: theme.bar }]}>
                  <Text style={{ color: theme.text, fontFamily, fontSize: 16, fontWeight: '700' }}>{b.title}</Text>
                  {!!b.author && <Text style={{ color: theme.text, fontSize: 14, marginTop: 2 }}>{b.author}</Text>}
                  <Text style={{ color: theme.muted, fontSize: 12, marginTop: 4 }}>{b.source + (/\.epub$/i.test(b.file) ? ' · EPUB' : '')}</Text>
                  <View style={styles.cardButtons}>
                    <Pressable onPress={() => openLibraryBook(b)} style={[styles.smallBtn, { backgroundColor: theme.text, borderColor: theme.text }]}>
                      <Text style={{ color: theme.bg, fontWeight: '700', fontSize: 14 }}>Open</Text>
                    </Pressable>
                    <Pressable onPress={() => deleteLibraryBook(b)} style={[styles.smallBtn, { borderColor: theme.muted + '99' }]}>
                      <Text style={{ color: theme.text, fontWeight: '600', fontSize: 14 }}>Delete</Text>
                    </Pressable>
                  </View>
                </View>
              )}
            />
          )}
        </View>
      )}

      {panel === 'search' && (
        <View style={[styles.panel, { backgroundColor: theme.bg, paddingTop: insets.top, flexDirection: 'column' }]}>
          <View style={styles.panelHeader}>
            <Pressable onPress={() => setPanel(null)} hitSlop={10}>
              <Text style={[styles.panelBack, { color: theme.text }]}>‹ Back</Text>
            </Pressable>
            <Text style={[styles.panelTitle, { color: theme.text }]}>Find books</Text>
            <Pressable onPress={() => setPanel('library')} hitSlop={10}>
              <Text style={[styles.panelBack, { color: theme.text }]}>Library</Text>
            </Pressable>
          </View>
          <View style={styles.searchRow}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Title or author"
              placeholderTextColor={theme.muted}
              returnKeyType="search"
              onSubmitEditing={runSearch}
              autoCorrect={false}
              autoCapitalize="none"
              style={[styles.input, { color: theme.text, borderColor: theme.muted + '99', backgroundColor: theme.bar }]}
            />
            <Pressable onPress={runSearch} style={[styles.smallBtn, { backgroundColor: theme.text, borderColor: theme.text, alignSelf: 'stretch', justifyContent: 'center', borderRadius: 10, paddingHorizontal: 16 }]}>
              <Text style={{ color: theme.bg, fontWeight: '700', fontSize: 14 }}>Search</Text>
            </Pressable>
          </View>
          <Pressable
            onPress={() => setSourcesOpen((o) => !o)}
            style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 12, marginBottom: 8, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 10, backgroundColor: theme.bar, borderWidth: 1, borderColor: theme.muted + '44' }}
          >
            <Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>Sources</Text>
            <Text style={{ color: theme.muted, fontSize: 15 }}>
              {SOURCES.filter((x) => enabled[x.key]).length + ' of ' + SOURCES.length + ' on  ' + (sourcesOpen ? '⌃' : '⌄')}
            </Text>
          </Pressable>
          {sourcesOpen && (
            <View style={{ marginHorizontal: 12, marginBottom: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.muted + '44', overflow: 'hidden' }}>
              {SOURCES.map((src, i) => (
                <Pressable
                  key={src.key}
                  onPress={() => setEnabled((e) => ({ ...e, [src.key]: !e[src.key] }))}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, paddingHorizontal: 14, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderColor: theme.muted + '55' }}
                >
                  <Text style={{ color: theme.text, fontSize: 15 }}>{src.label}</Text>
                  <Text style={{ color: enabled[src.key] ? theme.text : theme.muted + '88', fontSize: 17, fontWeight: '700' }}>{enabled[src.key] ? '✓' : '○'}</Text>
                </Pressable>
              ))}
            </View>
          )}
          {!searched && !searching && (
            <Text style={[styles.smallNote, { color: theme.muted, paddingHorizontal: 14, marginTop: 0, marginBottom: 6 }]}>
              Results are previews: tap Preview to check the details, then Download.
            </Text>
          )}
          {searching && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 14 }}>
              <ActivityIndicator color={theme.text} />
              <Text style={[styles.hint, { color: theme.muted }]}>
                {'Searching... ' + searchProgress.done + ' of ' + searchProgress.total + ' sites done' +
                  (results.length ? ' · ' + results.length + ' found so far' : '')}
              </Text>
            </View>
          )}
          {!searching && searched && (
            <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15, paddingHorizontal: 14, paddingTop: 4, paddingBottom: 4 }}>
              {results.length === 1 ? '1 result' : results.length + ' results'}
            </Text>
          )}
          {!searching && searched && searchNotes.length > 0 && (
            <Text style={[styles.smallNote, { color: theme.muted, paddingHorizontal: 14, marginTop: 0, marginBottom: 4 }]}>
              {searchNotes.join('  ·  ')}
            </Text>
          )}
          {!searching && searched && results.length === 0 && (
            <Text style={[styles.hint, { color: theme.muted, textAlign: 'left', paddingHorizontal: 14, paddingTop: 8 }]}>
              Nothing found. Try fewer words, or the author's last name.
            </Text>
            )}
          {results.length > 0 && (
            <View style={{ flex: 1, minHeight: 200 }}>
              <FlatList
                style={{ flex: 1 }}
                data={results}
                keyExtractor={(r) => r.key}
                extraData={[dl, expanded, library, themeKey]}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 40 }}
                renderItem={({ item: r }) => renderResult(r)}
              />
            </View>
          )}
        </View>
      )}

      {menuMounted && (
        <View style={StyleSheet.absoluteFill}>
          <Animated.View
            style={[StyleSheet.absoluteFill, { backgroundColor: '#000', opacity: slide.interpolate({ inputRange: [0, 1], outputRange: [0, 0.45] }) }]}
          >
            <Pressable style={styles.fill} onPress={closeMenu} />
          </Animated.View>
          <Animated.View
            style={[
              styles.drawer,
              {
                width: drawerW,
                paddingTop: insets.top + 8,
                backgroundColor: theme.bg,
                transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-drawerW, 0] }) }],
              },
            ]}
          >
            <ScrollView contentContainerStyle={styles.drawerContent}>
              <Text numberOfLines={2} style={[styles.drawerTitle, { color: theme.text }]}>
                {fileName ?? 'No book open'}
              </Text>
              {!!fileName && wideButton('Home', goHome, true)}
              {!!fileName && (
                <Text style={[styles.smallNote, { color: theme.muted, marginTop: -4, textAlign: 'center' }]}>
                  Closes this book. Your page is saved.
                </Text>
              )}

              <Text style={[styles.sectionLabel, { color: theme.muted }]}>VIEW</Text>
              {segmented(MODE_CHOICES.filter((m) => !(m.key === 'original' && book && book.kind === 'epub')), viewMode, chooseMode)}
              <View style={styles.switchRow}>
                <Text style={{ color: theme.text, fontSize: 16 }}>Two pages at once</Text>
                <Switch value={twoUp} onValueChange={setTwoUp} disabled={viewMode === 'scroll'} />
              </View>
              {viewMode === 'scroll' && (
                <Text style={[styles.smallNote, { color: theme.muted }]}>
                  Choose Pages or Original to see two pages side by side.
                </Text>
              )}

              <Text style={[styles.sectionLabel, { color: theme.muted }]}>TEXT</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                {chip('A−', false, () => setFontSize((s) => Math.max(12, s - 1)))}
                <Text style={{ color: theme.text, fontSize: 16, fontWeight: '600', minWidth: 52, textAlign: 'center' }}>{fontSize + ' pt'}</Text>
                {chip('A+', false, () => setFontSize((s) => Math.min(32, s + 1)))}
              </View>
              {disclosure('Font', readingFont.label, fontsOpen, () => setFontsOpen((o) => !o))}
              {fontsOpen && (
                <View style={{ marginTop: 6, borderRadius: 10, borderWidth: 1, borderColor: theme.muted + '44', overflow: 'hidden' }}>
                  {READING_FONTS.map((f, i) => (
                    <Pressable
                      key={f.key}
                      onPress={() => { setFontKey(f.key); setFontsOpen(false); }}
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, paddingHorizontal: 14, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderColor: theme.muted + '55' }}
                    >
                      <Text style={{ color: theme.text, fontSize: 17, fontFamily: f.family }}>{f.label}</Text>
                      {f.key === fontKey && <Text style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>✓</Text>}
                    </Pressable>
                  ))}
                </View>
              )}
              {viewMode === 'pages' && (
                <View style={styles.switchRow}>
                  <Text style={{ color: theme.text, fontSize: 16, flex: 1, paddingRight: 12 }}>
                    Shrink text to fit each page
                  </Text>
                  <Switch value={fitPage} onValueChange={setFitPage} />
                </View>
              )}
              {viewMode === 'original' && (
                <Text style={[styles.smallNote, { color: theme.muted }]}>
                  Size and font only change the Scroll and Pages views. Original shows the pages exactly as printed.
                </Text>
              )}

              <Text style={[styles.sectionLabel, { color: theme.muted }]}>THEME</Text>
              {segmented((Object.keys(THEMES) as ThemeKey[]).map((k) => ({ key: k, label: THEMES[k].name })), themeKey, setThemeKey)}

              {book && book.toc.length > 0 && (
                <>
                  <Text style={[styles.sectionLabel, { color: theme.muted }]}>CONTENTS</Text>
                  {renderTocRows()}
                </>
              )}

              <View style={{ marginTop: 28 }}>
                {wideButton('Open a file', pickPdf, !fileName)}
                {wideButton('Library', () => { closeMenu(); setPanel('library'); })}
                {wideButton('Find books', () => { closeMenu(); setPanel('search'); })}
              </View>

              {/* === ZLIB UI === kept out of the way at the bottom of the menu */}
              <Text style={[styles.sectionLabel, { color: theme.muted }]}>MORE</Text>
              {disclosure('Z-Library account', zSaved ? 'Saved' : 'Not set', zlibOpen, () => setZlibOpen((o) => !o))}
              {zlibOpen && (
                <View style={{ marginTop: 8 }}>
                  <Text style={[styles.smallNote, { color: theme.muted, marginTop: 0 }]}>
                    Paste the remix-userid and remix-userkey cookies from a signed-in Z-Library session. They are only kept in memory.
                  </Text>
                  <TextInput
                    value={zUserId}
                    onChangeText={setZUserId}
                    placeholder="remix-userid"
                    placeholderTextColor={theme.muted}
                    autoCorrect={false}
                    autoCapitalize="none"
                    style={[styles.input, { color: theme.text, borderColor: theme.muted + '99', backgroundColor: theme.bar, marginTop: 8 }]}
                  />
                  <TextInput
                    value={zUserKey}
                    onChangeText={setZUserKey}
                    placeholder="remix-userkey"
                    placeholderTextColor={theme.muted}
                    autoCorrect={false}
                    autoCapitalize="none"
                    style={[styles.input, { color: theme.text, borderColor: theme.muted + '99', backgroundColor: theme.bar, marginTop: 8 }]}
                  />
                  <Pressable
                    onPress={applyZlibAuth}
                    style={[styles.smallBtn, { marginTop: 10, alignSelf: 'flex-start', backgroundColor: theme.text, borderColor: theme.text }]}
                  >
                    <Text style={{ color: theme.bg, fontWeight: '700', fontSize: 14 }}>
                      {zSaved ? 'Saved · update' : 'Save credentials'}
                    </Text>
                  </Pressable>
                </View>
              )}
            </ScrollView>
          </Animated.View>
        </View>
      )}
    </View>
  );
}
