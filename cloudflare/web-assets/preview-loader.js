// preview-loader.js — added to a preview build's page by publish-preview.mjs, ahead of the engine.
//
// The engine's player downloads ONE file, assets.pack. A preview's pack is stored as several parts instead (pack.json
// lists them): the upload tool takes at most 300 MiB per file, and files this size also stay in the browser's cache,
// so a second visit does not download the game again. This gives the player what it asked for: one download, made of
// the parts in order. It also writes how far the download is under the page's spinner.
(() => {
  const plainFetch = window.fetch.bind(window);
  const isPack = (url) => /(^|\/)assets\.pack($|[?#])/.test(url);
  const mb = (bytes) => Math.round(bytes / 1048576);

  const line = document.createElement("div");
  line.style.cssText = "font:500 13px system-ui,sans-serif;color:#69727f;font-variant-numeric:tabular-nums";
  const show = (got, total) => {
    const overlay = document.getElementById("start"); // the player's "Loading…" screen; it removes it when the game is up
    if (!overlay) return;
    if (!line.isConnected) overlay.appendChild(line);
    line.textContent = `${Math.floor((got / total) * 100)}%  ·  ${mb(got)} of ${mb(total)} MB`;
  };

  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isPack(url)) return plainFetch(input, init);
    return (async () => {
      const listed = await plainFetch("pack.json", { cache: "no-cache" });
      if (!listed.ok) return listed; // the player reports the status
      const pack = await listed.json();
      let next = 0;
      let reader = null;
      let got = 0;
      const body = new ReadableStream({
        async pull(controller) {
          for (;;) {
            if (!reader) {
              if (next >= pack.parts.length) {
                controller.close();
                return;
              }
              // No cache option: a part's name carries its contents' fingerprint, so the browser's copy is always right.
              const part = await plainFetch(pack.parts[next].file);
              if (!part.ok || !part.body) throw new Error(`pack part ${next + 1} of ${pack.parts.length}: HTTP ${part.status}`);
              reader = part.body.getReader();
            }
            const { done, value } = await reader.read();
            if (done) {
              reader = null;
              next++;
              continue;
            }
            got += value.length;
            show(got, pack.total);
            controller.enqueue(value);
            return;
          }
        },
        cancel(reason) {
          return reader?.cancel(reason);
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream", "Content-Length": String(pack.total) },
      });
    })();
  };
})();
