/**
 * Source of the bridge SDK served at /s/_sdk/mavio.js (ADR-034). It runs inside
 * the sandboxed frame and only talks to its parent window over postMessage.
 * It holds no credentials and does not fetch anything; the host validates and
 * executes every request (see bridge.ts).
 */
export const BRIDGE_SDK_JS = `(function () {
  "use strict";
  var pending = new Map();
  var seq = 0;

  function send(message) {
    return new Promise(function (resolve, reject) {
      var id = "r" + (++seq) + "-" + Math.random().toString(36).slice(2);
      pending.set(id, { resolve: resolve, reject: reject });
      message.id = id;
      // The frame has an opaque origin, so the target origin cannot be named.
      // The only window that receives this is the parent that embedded the Space.
      window.parent.postMessage(message, "*");
    });
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== "object" || typeof data.id !== "string") return;
    var entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.ok) entry.resolve(data.result);
    else entry.reject(Object.assign(new Error(data.error && data.error.message || "call failed"), { code: data.error && data.error.code }));
  });

  window.mavio = {
    call: function (integration, tool, args) {
      return send({ type: "call", integration: String(integration), tool: String(tool), args: args || {} });
    },
    confirmedCall: function (integration, tool, args) {
      return send({ type: "call", integration: String(integration), tool: String(tool), args: args || {}, confirmed: true });
    },
    route: function (path) {
      return send({ type: "route", path: String(path) });
    },
    openLink: function (url) {
      return send({ type: "openLink", url: String(url) });
    }
  };
})();
`;
