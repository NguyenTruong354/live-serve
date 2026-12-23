// live-serve --console: sends the page's console output and errors to live-serve, which prints them, so
// they can be read for a phone too. Served at /__live/console.js and loaded at the top of every HTML
// page, before the page's own scripts. Messages to /__live/console are a letter for the level and the text.
// Written for browsers back to Safari 13: no optional chaining, no `??`.
(function () {
  "use strict";
  if (window.__liveConsole) return;
  window.__liveConsole = true;

  var LEVELS = { log: "l", info: "i", warn: "w", error: "e", debug: "d" };
  var MAX_TEXT = 4000; // characters a message; the server closes the socket on much more
  var MAX_QUEUE = 200; // messages kept while there is no connection
  var MAX_BUFFERED = 1000000; // bytes on their way, for a page that logs in a loop
  var socket = null;
  var opened = false;
  var queue = [];
  var budget = 0; // values one message may still show, so that logging a huge object does not freeze the page

  function describe(el) {
    if (!el || !el.tagName) return String(el);
    var s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    var cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean) : [];
    for (var i = 0; i < Math.min(cls.length, 2); i++) s += "." + cls[i];
    return "<" + s + ">";
  }

  // Close to what the console prints: strings as they are at the top level, quoted inside objects,
  // DOM nodes as <tag#id.class>, cycles as [Circular], depth and size capped.
  function show(v, depth, seen, top) {
    if (budget-- <= 0) return "…";
    var t = typeof v;
    if (v === null) return "null";
    if (t === "undefined") return "undefined";
    if (t === "string") return top ? v : JSON.stringify(v.length > 500 ? v.slice(0, 500) + "…" : v);
    if (t === "number" || t === "boolean") return String(v);
    if (t === "bigint") return v + "n";
    if (t === "symbol") return v.toString();
    if (t === "function") return "ƒ " + (v.name || "anonymous") + "()";
    if (v instanceof Error) return errorWithStack(v);
    if (typeof Node !== "undefined" && v instanceof Node) {
      return v.nodeType === 1 ? describe(v) : v.nodeType === 3 ? JSON.stringify(v.textContent) : v.nodeName;
    }
    if (v === window) return "[Window]";
    if (seen.indexOf(v) >= 0) return "[Circular]";
    if (depth > 3) return Array.isArray(v) ? "[Array(" + v.length + ")]" : "{…}";
    seen = seen.concat([v]);
    var parts = [], i;
    try {
      if (Array.isArray(v)) {
        for (i = 0; i < Math.min(v.length, 50); i++) parts.push(show(v[i], depth + 1, seen));
        if (v.length > 50) parts.push("… " + (v.length - 50) + " more");
        return "[" + parts.join(", ") + "]";
      }
      if (v instanceof Map || v instanceof Set) {
        var name = v instanceof Map ? "Map" : "Set";
        v.forEach(function (val, key) {
          if (parts.length < 50) parts.push(name === "Map" ? show(key, depth + 1, seen) + " => " + show(val, depth + 1, seen) : show(val, depth + 1, seen));
        });
        return name + "(" + v.size + ") {" + parts.join(", ") + "}";
      }
      if (v instanceof Date) return isNaN(v) ? "Invalid Date" : v.toISOString();
      if (v instanceof RegExp) return String(v);
      if (typeof Promise !== "undefined" && v instanceof Promise) return "Promise";
      var keys = Object.keys(v);
      for (i = 0; i < Math.min(keys.length, 50); i++) {
        var k = keys[i], val;
        try { val = v[k]; } catch (e) { val = "[getter threw]"; }
        parts.push((/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)) + ": " + show(val, depth + 1, seen));
      }
      if (keys.length > 50) parts.push("… " + (keys.length - 50) + " more");
      var ctor = v.constructor && v.constructor.name;
      return (ctor && ctor !== "Object" ? ctor + " " : "") + "{" + parts.join(", ") + "}";
    } catch (e) {
      return "[unreadable]";
    }
  }

  // The stack's frames, without the "Name: message" line Chrome starts it with.
  function stackOf(err) {
    var lines = String(err.stack || "").split("\n").filter(function (l) { return l.trim() && l.indexOf("/__live/console.js") < 0; });
    if (lines.length && !/^\s*at /.test(lines[0]) && lines[0].indexOf(String(err.message)) >= 0) lines.shift();
    return lines.slice(0, 8).join("\n");
  }

  function errorWithStack(err) {
    var stack = stackOf(err);
    return (err.name || "Error") + ": " + err.message + (stack ? "\n" + stack : "");
  }

  function cap(s, n) {
    return s.length > n ? s.slice(0, n) + "… (" + (s.length - n) + " more characters)" : s;
  }

  // console.log("%s is %d", a, b) and %c styling, the common cases.
  function format(args) {
    budget = 1000;
    args = Array.prototype.slice.call(args);
    var out = [];
    if (typeof args[0] === "string" && args[0].indexOf("%") >= 0) {
      var rest = args.slice(1);
      var first = args[0].replace(/%([sdifoOc%])/g, function (m, f) {
        if (f === "%") return "%";
        if (!rest.length) return m;
        var a = rest.shift();
        if (f === "c") return "";
        if (f === "d" || f === "i") return String(parseInt(a, 10));
        if (f === "f") return String(parseFloat(a));
        return f === "s" && typeof a === "string" ? a : show(a, 0, [], f === "s");
      });
      out.push(first);
      args = rest;
    } else if (args.length) {
      out.push(show(args.shift(), 0, [], true));
    }
    for (var i = 0; i < args.length; i++) out.push(show(args[i], 0, [], true));
    return out.join(" ");
  }

  // ---- To live-serve ----

  function log(level, text) {
    var message = LEVELS[level] + cap(text, MAX_TEXT);
    if (socket && socket.readyState === 1) {
      if (socket.bufferedAmount < MAX_BUFFERED) socket.send(message);
    } else if (queue.length < MAX_QUEUE) {
      queue.push(message);
    }
  }

  function connect() {
    if (socket && socket.readyState < 2) return;
    socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/__live/console");
    socket.onopen = function () {
      if (!opened) socket.send("o" + cap(location.pathname, 500));
      opened = true;
      queue.forEach(function (message) { socket.send(message); });
      queue = [];
    };
    socket.onclose = function () { setTimeout(connect, 1000); };
  }

  // ---- What is sent ----

  ["log", "info", "warn", "error", "debug"].forEach(function (level) {
    var original = console[level];
    if (typeof original !== "function") return;
    console[level] = function () {
      try { log(level, format(arguments)); } catch (e) { /* never break the page's logging */ }
      return original.apply(this, arguments);
    };
  });
  // These take one value to show; what else they are given is options.
  ["dir", "table"].forEach(function (name) {
    var original = console[name];
    if (typeof original !== "function") return;
    console[name] = function (value) {
      try { log("log", format([value])); } catch (e) { /* as above */ }
      return original.apply(this, arguments);
    };
  });
  var originalAssert = console.assert;
  if (typeof originalAssert === "function") {
    console.assert = function (ok) {
      if (!ok) log("error", "Assertion failed" + (arguments.length > 1 ? ": " + format(Array.prototype.slice.call(arguments, 1)) : ""));
      return originalAssert.apply(this, arguments);
    };
  }

  // In the capture phase: an <img>, <script> or <link> that fails to load does not bubble.
  function resourceError(e) {
    var target = e.target;
    if (target && target !== window && target.tagName) {
      log("error", "Failed to load " + describe(target) + " " + (target.currentSrc || target.src || target.href || ""));
      return true;
    }
    return false;
  }

  window.addEventListener("error", function (e) {
    if (resourceError(e)) return;
    var where = e.filename ? " (" + e.filename + ":" + e.lineno + ":" + e.colno + ")" : "";
    var stack = e.error && e.error.stack ? stackOf(e.error) : "";
    var message = e.message || "error";
    // Chrome's message already says "Uncaught Error: ...", Safari's and Firefox's do not.
    log("error", (/^Uncaught\b/.test(message) ? "" : "Uncaught ") + message + where + (stack ? "\n" + stack : ""));
  }, true);

  window.addEventListener("unhandledrejection", function (e) {
    budget = 1000;
    log("error", "Unhandled promise rejection: " + show(e.reason, 0, [], true));
  });

  connect();
})();
