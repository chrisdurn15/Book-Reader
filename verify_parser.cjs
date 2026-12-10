async function run() {
  const url = 'https://libgen.li/edition.php?id=312750';
  const html = await (await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)' } })).text();
  // Find format download links
  const formats = ['epub', 'pdf', 'mobi', 'azw3', 'fb2', 'txt', 'doc', 'cbz', 'djvu'];
  for (const fmt of formats) {
    const idx = html.toLowerCase().indexOf(fmt);
    if (idx > -1) {
      console.log('FOUND', fmt, 'at', idx);
      console.log('CONTEXT:', html.slice(idx - 40, idx + 40));
    }
  }
}
run();
