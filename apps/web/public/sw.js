/* global self, caches, fetch, URL, Response, AbortController, setTimeout, clearTimeout */

const CACHE_BUILD_REVISION = /* __BOTCAMP_SW_BUILD_REV__ */ "";
const CACHE_BASE = /* __BOTCAMP_SW_CACHE_BASE__ */ "botcamp-app-shell-v1.8.0-rc.1";
const CACHE_NAME = CACHE_BUILD_REVISION ? `${CACHE_BASE}-${CACHE_BUILD_REVISION}` : CACHE_BASE;
const CACHE_PREFIX = "botcamp-app-shell-";
const CORE_SHELL_URLS = ["/", "/index.html", "/manifest.webmanifest"];
const BUILT_ASSET_URLS = /* __BOTCAMP_PRECACHE_ASSETS__ */ [];
const PRECACHE_URLS = Array.from(
  new Set([...CORE_SHELL_URLS, ...BUILT_ASSET_URLS]),
);
const NAVIGATION_TIMEOUT_MS = 4500;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(PRECACHE_URLS);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const staleShellCaches = keys.filter(
        (key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME,
      );
      const openClients =
        self.clients && typeof self.clients.matchAll === "function"
          ? await self.clients.matchAll({ type: "window" })
          : [];
      // Retain at most the single most-recent prior shell cache while older window tabs remain open
      const cachesToDelete =
        openClients.length > 0 && staleShellCaches.length > 0
          ? staleShellCaches.slice(0, -1)
          : staleShellCaches;
      await Promise.all(cachesToDelete.map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

function hasBypassRequestHeaders(headers) {
  if (!headers) {
    return false;
  }
  if (typeof headers.keys === "function") {
    for (const rawName of headers.keys()) {
      if (String(rawName).toLowerCase().startsWith("x-botcamp-")) {
        return true;
      }
    }
  } else if (typeof headers.forEach === "function") {
    let found = false;
    headers.forEach((_value, rawName) => {
      if (String(rawName).toLowerCase().startsWith("x-botcamp-")) {
        found = true;
      }
    });
    if (found) {
      return true;
    }
  }
  return false;
}

async function fetchNavigationWithTimeout(request, timeoutMs) {
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      if (controller) {
        controller.abort();
      }
      reject(new Error("sw-navigation-timeout"));
    }, timeoutMs);
  });

  try {
    const fetchPromise = controller
      ? fetch(request, { signal: controller.signal })
      : fetch(request);
    return await Promise.race([fetchPromise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

async function matchCachedAppShell(request) {
  const cache = await caches.open(CACHE_NAME);
  return (
    (await cache.match("/index.html")) ||
    (await cache.match("/")) ||
    (await cache.match(request)) ||
    (typeof caches.match === "function"
      ? (await caches.match("/index.html")) || (await caches.match("/"))
      : undefined)
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/v1/") ||
    url.pathname === "/metrics" ||
    url.pathname === "/healthz" ||
    url.pathname === "/sw.js" ||
    request.headers.has("authorization") ||
    request.headers.has("x-actor-handle") ||
    hasBypassRequestHeaders(request.headers) ||
    (request.headers.get("accept") || "").includes("text/event-stream")
  ) {
    return;
  }

  const isNavigation =
    request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname === "/index.html";

  if (isNavigation) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetchNavigationWithTimeout(
            request,
            NAVIGATION_TIMEOUT_MS,
          );
          if (networkResponse && networkResponse.status === 200) {
            const cache = await caches.open(CACHE_NAME);
            const copyIndex = networkResponse.clone();
            const copyRoot = networkResponse.clone();
            await Promise.all([
              cache.put("/index.html", copyIndex),
              cache.put("/", copyRoot),
            ]);
            return networkResponse;
          }
          if (!networkResponse || networkResponse.status >= 500) {
            const cached = await matchCachedAppShell(request);
            if (cached) {
              return cached;
            }
            if (networkResponse) {
              return networkResponse;
            }
          }
          if (networkResponse) {
            return networkResponse;
          }
        } catch {
          // Network failure or 4500 ms timeout -> fall back to cached app shell below
        }

        const cached = await matchCachedAppShell(request);
        if (cached) {
          return cached;
        }
        return new Response("Offline", {
          status: 503,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached =
          (await cache.match(request)) ||
          (typeof caches.match === "function"
            ? await caches.match(request)
            : undefined);
        if (cached) {
          return cached;
        }
        const networkResponse = await fetch(request);
        if (networkResponse && networkResponse.status === 200) {
          await cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      })(),
    );
    return;
  }

  if (url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        const revalidatePromise = fetch(request).then(async (res) => {
          if (res && res.status === 200) {
            await cache.put(request, res.clone());
          }
          return res;
        });

        if (cached) {
          event.waitUntil(
            revalidatePromise.catch(() => {
              // Keep cached manifest when offline
            }),
          );
          return cached;
        }

        return revalidatePromise;
      })(),
    );
  }
});

// Web Push is only a wake-up. Ignore incoming data and never display account,
// circle, counterpart or agreement content on a shared device's lock screen.
self.addEventListener("push", (event) => {
  event.waitUntil(self.registration.showNotification("BotCamp", {
    body: "有合作事项待你处理，登录后查看。",
    tag: "botcamp-project",
  }));
});

self.addEventListener("notificationclick", (event) => {
  if (event.notification.tag !== "botcamp-project") return;
  event.notification.close();
  event.waitUntil(self.clients.openWindow(new URL("/#bc-notifications", self.location.origin).href));
});
