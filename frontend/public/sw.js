/* Service worker của Bếp Việt.
 * - Web Push cho chuông hẹn giờ khi vào bếp (giữ nguyên hành vi cũ).
 * - Cache app-shell + ảnh món để mở nhanh và dùng tạm khi mất mạng.
 * Không bao giờ cache /api (dữ liệu cá nhân, đăng nhập) hay request khác origin.
 * Cache chỉ là phần phụ: CacheStorage lỗi (hết quota, hỏng, chế độ riêng tư) không bao giờ được
 * làm hỏng một response mạng đã thành công. Mọi thao tác cache đều tự bắt lỗi riêng. */

// __BUILD_ID__ được thay bằng mã build mỗi lần deploy (vite.config.ts) để trình duyệt nhận bản mới.
const VERSION = 'bv-__BUILD_ID__';
const SHELL_CACHE = `bep-viet-shell-${VERSION}`;
const ASSET_CACHE = `bep-viet-assets-${VERSION}`;
const IMAGE_CACHE = 'bep-viet-images-v1';
const DATA_CACHE = 'bep-viet-data-v1';
// Kho món trang tự lưu (src/data/recipeApi.ts) để lần mở sau hiện ngay: không được dọn khi cập nhật.
const CATALOG_CACHE = 'bep-viet-catalog-v1';
const KEEP = [SHELL_CACHE, ASSET_CACHE, IMAGE_CACHE, DATA_CACHE, CATALOG_CACHE];
// Ảnh món: giữ tối đa 250 ảnh (khoảng 25-40 MB với ảnh 480-960 px), bỏ ảnh dùng lâu nhất khi đầy.
// Ảnh quá lớn (> 1,5 MB) không lưu để khỏi chiếm chỗ của hàng chục ảnh khác.
const MAX_IMAGES = 250;
const MAX_IMAGE_BYTES = 1_500_000;
// Tên tệp ảnh không có hash nên bản lưu quá 7 ngày được kiểm tra lại ở nền (khớp max-age ở vercel.json).
const IMAGE_REVALIDATE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ASSETS = 80;
const OFFLINE_URL = '/offline.html';
// Điều hướng chờ mạng tối đa chừng này rồi mở app-shell đã lưu (nếu có).
const NAVIGATION_TIMEOUT_MS = 4000;
const SHELL_URLS = [
  '/',
  OFFLINE_URL,
  '/offline.js',
  '/manifest.webmanifest',
  '/images/brand/icon-192.png',
  '/icons/apple-touch-icon.png',
];
// Bản lưu sẵn kho món: app chỉ đọc khi API lỗi/chậm, nên nạp sẵn một lần mỗi bản build để vẫn
// dùng được khi mất mạng (thay vì tải 1 MB ở mọi lần mở trang).
const CATALOG_SNAPSHOT_URL = '/data/recipe-catalog.json';

async function openCache(name) {
  try {
    return await caches.open(name);
  } catch {
    return undefined;
  }
}

async function matchCache(name, request, options) {
  try {
    const cache = await openCache(name);
    return cache ? await cache.match(request, options) : undefined;
  } catch {
    return undefined;
  }
}

async function putCache(name, request, response, max) {
  try {
    const cache = await openCache(name);
    if (!cache) return;
    await cache.put(request, response);
    if (max) await trimCache(cache, max);
  } catch {
    // Không ghi được cache: bỏ qua, response mạng vẫn được trả cho trang.
  }
}

async function trimCache(cache, max) {
  try {
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - max; i += 1) await cache.delete(keys[i]);
  } catch {
    // Dọn cache là việc phụ.
  }
}

// Ghi cache ở nền (không chặn response); event.waitUntil giữ SW sống tới khi ghi xong.
function storeInBackground(event, name, request, response, max) {
  const task = putCache(name, request, response, max);
  try {
    event.waitUntil(task);
  } catch {
    // waitUntil có thể ném nếu sự kiện đã kết thúc; task vẫn chạy và tự bắt lỗi.
  }
}

async function precache(name, urls) {
  const cache = await openCache(name);
  if (!cache) return;
  // Tệp phụ: từng URL riêng, một tệp lỗi không làm hỏng cả lần cài đặt.
  await Promise.all(
    urls.map(async (url) => {
      try {
        const response = await fetch(new Request(url, { cache: 'no-cache' }));
        if (cacheable(response)) await cache.put(url, response);
      } catch {
        // Bỏ qua: tệp sẽ được lưu ở lần tải thật sau.
      }
    }),
  );
}

// Tệp build mà index.html nạp ngay khi mở (script, CSS, modulepreload).
function entryAssets(html) {
  const urls = new Set();
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)) urls.add(match[1]);
  return [...urls];
}

async function fetchRequired(url, allowHtml) {
  const response = await fetch(new Request(url, { cache: 'no-cache' }));
  if (!cacheable(response) || (!allowHtml && isHtml(response))) {
    throw new Error(`Precache failed: ${url}`);
  }
  return response;
}

// Khung app (index.html + script/CSS nó nạp + trang ngoại tuyến) phải tải đủ, nếu không lần cài
// này thất bại: trình duyệt bỏ SW mới và giữ nguyên bản cũ cùng cache của nó (không kích hoạt
// một bản thiếu tệp rồi xoá cache cũ). Lỗi ghi cache (hết quota) thì bỏ qua để SW vẫn cập nhật.
async function precacheShell() {
  const [index, offline] = await Promise.all([
    fetchRequired('/', true),
    fetchRequired(OFFLINE_URL, true),
  ]);
  const assets = entryAssets(await index.clone().text());
  const assetResponses = await Promise.all(assets.map((url) => fetchRequired(url, false)));
  const cache = await openCache(SHELL_CACHE);
  if (!cache) return;
  const entries = [
    ['/', index],
    [OFFLINE_URL, offline],
    ...assets.map((url, i) => [url, assetResponses[i]]),
  ];
  try {
    // Script/CSS trước, index.html sau cùng: có '/' trong cache nghĩa là đã có đủ tệp của nó.
    for (const [url, response] of entries.reverse()) await cache.put(url, response);
  } catch {
    // Hết dung lượng: trang vẫn tải từ mạng; lối tắt ngoại tuyến kiểm tra đủ tệp trước khi dùng.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await precacheShell();
      try {
        await precache(
          SHELL_CACHE,
          SHELL_URLS.filter((url) => url !== '/' && url !== OFFLINE_URL),
        );
        await precache(DATA_CACHE, [CATALOG_SNAPSHOT_URL]);
      } catch {
        // Tệp phụ không được chặn việc cài SW.
      }
    })(),
  );
  // Lần cài đầu chưa có bản cũ: kích hoạt ngay. Bản cập nhật thì chờ người dùng bấm "Cập nhật".
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const names = await caches.keys();
        await Promise.all(
          names
            .filter((name) => name.startsWith('bep-viet-') && !KEEP.includes(name))
            .map((name) => caches.delete(name).catch(() => false)),
        );
      } catch {
        // Không dọn được cache cũ: lần kích hoạt sau sẽ thử lại.
      }
      try {
        await self.clients.claim();
      } catch {
        // Trang sẽ được điều khiển ở lần tải sau.
      }
    })(),
  );
});

function cacheable(response) {
  return Boolean(response && response.ok && response.type === 'basic');
}

// Vercel trả index.html (200) cho đường dẫn không có tệp: không được lưu nó thành script/ảnh/dữ liệu.
function isHtml(response) {
  return (response.headers.get('content-type') || '').includes('text/html');
}

function cacheableFile(response) {
  return cacheable(response) && !isHtml(response);
}

function isFreshImage(response) {
  const stored = Date.parse(response.headers.get('date') || '');
  return stored > 0 && Date.now() - stored < IMAGE_REVALIDATE_MS;
}

function cacheableImage(response) {
  if (!cacheableFile(response) || response.status !== 200) return false;
  const length = Number(response.headers.get('content-length'));
  return !(length > MAX_IMAGE_BYTES);
}

// Cache API không có thời điểm truy cập: ảnh vừa dùng mà đang ở nửa cũ của hàng thì ghi lại để
// chuyển xuống cuối (cache.keys() trả về theo thứ tự thêm vào), nhờ đó ảnh hay xem không bị dọn trước.
async function promoteImage(request) {
  try {
    const cache = await openCache(IMAGE_CACHE);
    if (!cache) return;
    const keys = await cache.keys();
    const index = keys.findIndex((key) => key.url === request.url);
    if (index < 0 || index >= keys.length - Math.floor(MAX_IMAGES / 2)) return;
    const entry = await cache.match(request, { ignoreVary: true });
    if (!entry) return;
    await cache.delete(request, { ignoreVary: true });
    await cache.put(request, entry);
  } catch {
    // Bỏ qua: chỉ ảnh hưởng thứ tự dọn cache.
  }
}

async function refreshImage(request) {
  try {
    // no-cache: hỏi lại máy chủ (ETag, thường trả 304 rất nhẹ) thay vì tin bản trong cache HTTP.
    const response = await fetch(new Request(request, { cache: 'no-cache' }));
    if (cacheableImage(response)) await putCache(IMAGE_CACHE, request, response, MAX_IMAGES);
  } catch {
    // Mất mạng: giữ bản đang có.
  }
}

// Ảnh món: cache-first. Có bản lưu thì trả ngay (không chờ mạng); bản quá 7 ngày được làm mới ở nền.
async function imageStrategy(event) {
  const { request } = event;
  const cached = await matchCache(IMAGE_CACHE, request, { ignoreVary: true });
  if (cached) {
    try {
      event.waitUntil(isFreshImage(cached) ? promoteImage(request) : refreshImage(request));
    } catch {
      // Bỏ qua.
    }
    return cached;
  }
  try {
    const response = await fetch(request);
    if (cacheableImage(response)) {
      storeInBackground(event, IMAGE_CACHE, request, response.clone(), MAX_IMAGES);
    }
    return response;
  } catch {
    return Response.error();
  }
}

async function networkFirst(event, cacheName) {
  const { request } = event;
  try {
    const response = await fetch(request);
    if (cacheableFile(response)) storeInBackground(event, cacheName, request, response.clone());
    return response;
  } catch {
    return (await matchCache(cacheName, request)) || Response.error();
  }
}

async function cacheFirst(event, cacheName, max) {
  const { request } = event;
  // Tệp build có hash trong tên: bất biến. caches.match tìm ở mọi cache (kể cả bản precache).
  let cached;
  try {
    cached = await caches.match(request);
  } catch {
    cached = undefined;
  }
  if (cached) return cached;
  const response = await fetch(request);
  if (cacheableFile(response)) storeInBackground(event, cacheName, request, response.clone(), max);
  return response;
}

// App-shell đã lưu chỉ dùng được khi đủ script/CSS mà nó nạp; thiếu thì trả trang ngoại tuyến
// thay vì một trang trắng (index.html mới trỏ tới tệp build chưa từng tải về).
async function cachedShell() {
  const shell = await matchCache(SHELL_CACHE, '/');
  if (!shell) return undefined;
  try {
    for (const url of entryAssets(await shell.clone().text())) {
      if (!(await caches.match(url))) return undefined;
    }
    return shell;
  } catch {
    return undefined;
  }
}

function keepAlive(event, promise) {
  try {
    event.waitUntil(promise);
  } catch {
    // Sự kiện đã kết thúc: việc nền vẫn chạy và tự bắt lỗi.
  }
}

// Mạng nghẽn: chờ tối đa NAVIGATION_TIMEOUT_MS rồi mở bản đã lưu (nếu có) cho khỏi treo màn hình
// trắng; bản tải từ mạng vẫn được lưu ở nền cho lần mở sau.
async function handleNavigation(event) {
  const { request } = event;
  let stored = Promise.resolve();
  const network = fetch(request).then((response) => {
    // Lưu app-shell mới nhất (SPA: mọi route dùng chung index.html). Bỏ qua phản hồi chuyển hướng:
    // trình duyệt từ chối dùng nó cho lần điều hướng sau.
    if (cacheable(response) && !response.redirected && isHtml(response)) {
      stored = putCache(SHELL_CACHE, '/', response.clone());
    }
    return response;
  });
  keepAlive(
    event,
    network.then(
      () => stored,
      () => undefined,
    ),
  );
  let timer;
  const slow = new Promise((resolve) => {
    timer = setTimeout(resolve, NAVIGATION_TIMEOUT_MS);
  }).then(cachedShell);
  try {
    const first = await Promise.race([network, slow]);
    if (first) return first;
    // Chưa có bản lưu dùng được: tiếp tục chờ mạng.
    return await network;
  } catch {
    return (
      (await cachedShell()) || (await matchCache(SHELL_CACHE, OFFLINE_URL)) || Response.error()
    );
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Dữ liệu cá nhân / đăng nhập / admin: luôn đi thẳng mạng, không cache.
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  // Tệp cho bot (không phải trang SPA): không lưu nhầm thành app-shell '/'.
  if (url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml') return;
  if (request.headers.has('authorization')) return;

  if (request.mode === 'navigate') {
    if (url.pathname.startsWith('/admin')) return;
    event.respondWith(handleNavigation(event));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(event, ASSET_CACHE, MAX_ASSETS));
    return;
  }
  if (url.pathname.startsWith('/images/')) {
    event.respondWith(imageStrategy(event));
    return;
  }
  if (url.pathname.startsWith('/data/')) {
    event.respondWith(networkFirst(event, DATA_CACHE));
    return;
  }
  // Tệp của trang ngoại tuyến (script, icon, manifest): ưu tiên mạng, mất mạng thì dùng bản precache.
  if (SHELL_URLS.includes(url.pathname) && url.pathname !== '/') {
    event.respondWith(networkFirst(event, SHELL_CACHE));
  }
});

// --- Web Push: chuông hẹn giờ khi vào bếp ------------------------------------------------

const ACTIONS = [
  { action: 'done', title: 'Xong rồi' },
  { action: 'snooze', title: 'Thêm 5 phút' },
];

function safeUrl(value) {
  // Chỉ mở trang vào bếp của chính ứng dụng.
  return typeof value === 'string' && value.startsWith('/cook') && !value.startsWith('//')
    ? value
    : '/cook';
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const url = safeUrl(data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const visible = windows.filter((client) => client.visibilityState === 'visible');
      // Trang đang mở trên màn hình đã tự đổ chuông: chỉ báo cho trang, không hiện trùng.
      if (visible.length) {
        for (const client of visible) {
          client.postMessage({ type: 'cook-timer-due', timerId: data.timer_id });
        }
        return;
      }
      await self.registration.showNotification(data.title || '⏰ Hết giờ rồi!', {
        body: data.body || 'Đến giờ kiểm tra món rồi.',
        tag: data.tag || 'cook-timer',
        renotify: true,
        requireInteraction: true,
        vibrate: [400, 200, 400, 200, 400],
        icon: '/images/brand/icon-192.png',
        badge: '/images/brand/icon-192.png',
        data: { url, timer_id: data.timer_id },
        actions: ACTIONS,
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const action = event.action === 'done' || event.action === 'snooze' ? event.action : 'open';
  const base = safeUrl(data.url);
  const target = new URL(base, self.location.origin);
  if (data.timer_id) target.searchParams.set('timer', data.timer_id);
  if (action !== 'open') target.searchParams.set('timerAction', action);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const cooking = windows.find((client) => new URL(client.url).pathname === '/cook');
      if (cooking) {
        cooking.postMessage({ type: 'cook-timer-action', timerId: data.timer_id, action });
        await cooking.focus();
        return;
      }
      await self.clients.openWindow(target.pathname + target.search);
    })(),
  );
});
