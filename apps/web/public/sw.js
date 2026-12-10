/* global self, caches, fetch, URL, Response */

const CACHE_NAME = "botcamp-app-shell-v1.4.0";
const CACHE_PREFIX = "botcamp-app-shell-";
const PRECACHE_URLS = ["/", "/index.html", "/manifest.webmanifest"];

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
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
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
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.status === 200) {
            const cache = await caches.open(CACHE_NAME);
            const copyIndex = networkResponse.clone();
            const copyRoot = networkResponse.clone();
            await Promise.all([
              cache.put("/index.html", copyIndex),
              cache.put("/", copyRoot),
            ]);
          }
          return networkResponse;
        } catch {
          const cache = await caches.open(CACHE_NAME);
          const cached =
            (await cache.match("/index.html")) ||
            (await cache.match("/")) ||
            (await cache.match(request));
          if (cached) {
            return cached;
          }
          return new Response("Offline", {
            status: 503,
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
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
