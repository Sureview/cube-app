/* CUBE access-code wallet add-on · wallet-v2.0 · 2026-12-23 · codesV2-v1.0
   Load AFTER the page's own wallet script (window.CUBEAccess). Adds:
   1. All-subject codes (a code whose subject is blank, e.g. a school trial
      code) are kept once as subject "*" and used for every subject.
   2. Transfer codes: "Make a transfer code" stores this device's class codes
      on the server for 7 days under a short code like K7P-29Q; typing that code
      on another device loads them all. Class codes only, no names.
   3. A "My codes" panel (CUBEAccess.openWallet()).
   4. A "cube:code" event after a code is in place, carrying the code's class
      and school, so a page can show the class the code belongs to.
   Needs Worker v5.9 (codesV2-v1.0) for transfer codes; everything else works
   with v5.8. Remove the <script> tag to roll back: the page's own wallet is
   untouched and its stored codes stay readable. */
(function () {
  "use strict";
  var A = window.CUBEAccess;
  if (!A || A.plus) return;

  var WORKER = "https://cube-proxy.alan-3e2.workers.dev";
  var STORE = "cubeAccessCodes";
  var XFER_RE = /^[A-HJ-NP-Z2-9]{3}-?[A-HJ-NP-Z2-9]{3}$/;   // no 0/O, 1/I/L

  var orig = {
    codeFor: A.codeFor, recordFor: A.recordFor, ensure: A.ensure,
    prompt: A.prompt, validate: A.validate, forget: A.forget
  };

  var NAMES = {
    EES: "Earth and Environmental Science", BIO: "Biology", CHEM: "Chemistry",
    PHYS: "Physics", INVSCI: "Investigating Science", BS: "Business Studies",
    LEG: "Legal Studies", ANCH: "Ancient History", MHIST: "Modern History",
    ECON: "Economics", GEO: "Geography", SOR2: "Studies of Religion II",
    HM: "Health and Movement Science", CF: "Community and Family Studies",
    ES: "Engineering Studies", VISART: "Visual Arts", HOSP: "Hospitality",
    MUS1: "Music 1"
  };

  function canon(s) { return A.canon ? A.canon(s) : String(s || "").toUpperCase(); }
  function normCode(s) { return String(s || "").toUpperCase().replace(/\s+/g, "").trim(); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  /* ── storage (same format as the page's wallet) ─────────────────────── */
  function load() {
    try {
      var o = JSON.parse(localStorage.getItem(STORE) || "null");
      if (Array.isArray(o)) return o;
      if (o && Array.isArray(o.codes)) return o.codes;
    } catch (e) {}
    return [];
  }
  function save(list) {
    try { localStorage.setItem(STORE, JSON.stringify({ v: 1, codes: list })); } catch (e) {}
  }
  function allSubjectsRec() {
    var list = load(), best = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].subject === "*" && (!best || (list[i].t || 0) > (best.t || 0))) best = list[i];
    }
    return best;
  }
  // r = {code, subject, cls, label, school}. Blank subject = all subjects.
  function putRec(r) {
    var code = normCode(r.code);
    if (!code) return;
    var all = !r.subject;
    var subj = all ? "*" : canon(r.subject);
    var list = load().filter(function (x) {
      if (normCode(x.code) === code) return false;
      if (all) return x.subject !== "*";
      return canon(x.subject) !== subj;
    });
    list.push({ code: code, subject: subj, cls: r.cls || "", label: r.label || "",
                school: r.school || "", t: Date.now() });
    save(list);
  }

  /* ── lookups that also see the all-subject code ─────────────────────── */
  function codeFor(subject) {
    var c = orig.codeFor(subject);
    if (c) return c;
    var r = allSubjectsRec();
    return r ? (r.code || "") : "";
  }
  function recordFor(subject) {
    return orig.recordFor(subject) || allSubjectsRec();
  }
  function headers(subject) {
    var c = codeFor(subject);
    return c ? { "X-Access-Code": c } : {};
  }
  function qs(subject) {
    var c = codeFor(subject);
    return c ? "&code=" + encodeURIComponent(c) : "";
  }

  /* ── after a code is accepted: learn its school, move all-subject codes
        to "*", and tell the page the code's class ─────────────────────── */
  function lookUp(code) {
    return fetch(WORKER + "/access?code=" + encodeURIComponent(normCode(code)))
      .then(function (r) { return r.json().then(function (d) { return { status: r.status, d: d }; }); })
      .catch(function () { return { status: 0, d: {} }; });
  }
  function announce(rec) {
    try {
      window.dispatchEvent(new CustomEvent("cube:code", { detail: {
        code: rec.code, subject: rec.subject, cls: rec.cls || "", school: rec.school || "" } }));
    } catch (e) {}
  }
  function afterCode(code) {
    if (!code) return code;
    lookUp(code).then(function (x) {
      var d = x.d || {};
      if (x.status !== 200 || !d.ok || d.kind !== "class") return;
      var rec = { code: code, subject: d.subject || "", cls: d.class || "", label: d.label || "", school: d.school || "" };
      putRec(rec);
      if (rec.cls && rec.school && rec.school !== "SIHS") announce(rec);
    });
    return code;
  }

  var currentSubject = "";
  function prompt(subject, opts) {
    currentSubject = subject || "";
    return orig.prompt(subject, opts).then(afterCode);
  }
  function ensure(subject, opts) {
    currentSubject = subject || "";
    if (orig.codeFor(subject)) return orig.ensure(subject, opts).then(afterCode);
    var r = allSubjectsRec();
    if (!r) return prompt(subject, opts);
    var gs = A.gateStatus ? A.gateStatus() : Promise.resolve(null);
    return gs.then(function () { return orig.validate(r.code); }).then(function (res) {
      if (res && (res.ok || res.reason === "offline")) return afterCode(r.code);
      try { orig.forget(r.code); } catch (e) {}
      return prompt(subject, opts);
    });
  }

  /* ── transfer codes ──────────────────────────────────────────────────── */
  function makeTransfer() {
    var codes = load().map(function (r) { return r.code; }).filter(Boolean);
    if (!codes.length) return Promise.resolve({ ok: false, message: "There are no codes on this device yet." });
    return fetch(WORKER + "/transfer", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codes: codes })
    }).then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, message: "Could not reach the server. Check your connection." }; });
  }
  function loadTransfer(t) {
    var clean = String(t || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return fetch(WORKER + "/transfer?t=" + encodeURIComponent(clean))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.ok && Array.isArray(d.codes)) {
          d.codes.forEach(function (c) {
            putRec({ code: c.code, subject: c.subject, cls: c["class"], label: c.label, school: c.school });
          });
        }
        return d;
      })
      .catch(function () { return { ok: false, message: "Could not reach the server. Check your connection." }; });
  }

  /* ── the page's own code box also takes a transfer code ─────────────── */
  function hookPrompt(ov) {
    var bx = ov.querySelector(".cubeac-bx");
    var input = ov.querySelector(".cubeac-in");
    var go = ov.querySelector(".cubeac-b.go");
    var msg = ov.querySelector(".cubeac-msg");
    if (!bx || !input || !go || bx.getAttribute("data-plus")) return;
    bx.setAttribute("data-plus", "1");
    var subject = currentSubject;
    var sm = bx.querySelector(".cubeac-sm");
    if (sm) sm.innerHTML = "Moving to a new device? Type the transfer code from your other device " +
      "(like K7P-29Q) in the box to bring all your codes across.";
    // When the page says a code wasn't recognised, ask the Worker why: a code
    // from a school that has been switched off gets the Worker's own message.
    var explained = "";
    try {
      new MutationObserver(function () {
        if (msg.className.indexOf("ok") !== -1) return;
        var v = normCode(input.value);
        if (!v || v === explained || !/not recognised|withdrawn/i.test(msg.textContent)) return;
        explained = v;
        lookUp(v).then(function (x) {
          var d = x.d || {};
          if (d.error === "school_off" && d.message && normCode(input.value) === v) msg.textContent = d.message;
        });
      }).observe(msg, { childList: true, characterData: true, subtree: true });
    } catch (e) {}
    var passThrough = false;
    // Listen on the box in the capture phase so this runs before the page's own
    // click handler on the button in every browser.
    bx.addEventListener("click", function (ev) {
      if (ev.target !== go) return;
      if (passThrough) { passThrough = false; return; }
      var v = normCode(input.value);
      if (!XFER_RE.test(v) || v.indexOf("-") !== 3) return;   // not a transfer code: normal check
      ev.preventDefault();
      ev.stopImmediatePropagation();
      go.disabled = true;
      msg.className = "cubeac-msg";
      msg.textContent = "Loading your codes…";
      loadTransfer(v).then(function (d) {
        if (d && d.ok) {
          var c = codeFor(subject);
          if (c) {
            input.value = c;
            input.dispatchEvent(new Event("input"));
            passThrough = true;
            go.disabled = false;
            go.click();                          // the page's own check runs on the real code
            return;
          }
          go.disabled = false;
          msg.className = "cubeac-msg ok";
          msg.textContent = (d.codes.length ? "Loaded " + d.codes.length + " code" + (d.codes.length === 1 ? "" : "s") +
            ", but none is for this subject." : "That transfer code holds no codes that still work.") +
            " Ask your teacher for this subject's code.";
          return;
        }
        if (d && d.error === "transfer_unknown") {   // maybe a class code that looks like one
          passThrough = true;
          go.disabled = false;
          go.click();
          return;
        }
        go.disabled = false;
        msg.className = "cubeac-msg";
        msg.textContent = (d && d.message) || "Could not load that transfer code.";
      });
    }, true);
  }
  try {
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        Array.prototype.forEach.call(m.addedNodes || [], function (n) {
          if (n.nodeType === 1 && n.classList && n.classList.contains("cubeac-ov")) hookPrompt(n);
        });
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}

  /* ── "My codes" panel ───────────────────────────────────────────────── */
  var CSS = [
    ".cubew-ov{position:fixed;inset:0;background:rgba(6,8,12,.82);backdrop-filter:blur(3px);z-index:2147483001;",
    "display:flex;align-items:center;justify-content:center;padding:18px;}",
    ".cubew-bx{background:#14171d;color:#e8eaf0;border:1px solid rgba(255,255,255,.14);border-radius:14px;max-width:440px;",
    "width:100%;max-height:90vh;overflow:auto;padding:22px;box-shadow:0 18px 60px rgba(0,0,0,.6);",
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;}",
    ".cubew-h{font-size:17px;font-weight:800;margin:0 0 8px;color:var(--gold,#f0c14b);}",
    ".cubew-p{font-size:13.5px;line-height:1.5;margin:0 0 12px;color:#aeb4c0;}",
    ".cubew-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;",
    "border-bottom:1px solid rgba(255,255,255,.08);font-size:13.5px;}",
    ".cubew-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#fff;letter-spacing:1px;}",
    ".cubew-x{background:none;border:0;color:#8b93a1;cursor:pointer;font-size:12px;text-decoration:underline;}",
    ".cubew-btns{display:flex;gap:9px;flex-wrap:wrap;margin-top:14px;}",
    ".cubew-b{flex:1;min-width:130px;padding:11px 14px;font-size:14px;font-weight:700;border-radius:9px;border:0;cursor:pointer;}",
    ".cubew-b.go{background:var(--gold,#f0c14b);color:#1a1a1a;}",
    ".cubew-b.sk{background:transparent;color:#8b93a1;border:1.5px solid rgba(255,255,255,.16);}",
    ".cubew-in{width:100%;box-sizing:border-box;padding:12px;font-size:18px;letter-spacing:2px;text-transform:uppercase;",
    "background:#0d1015;color:#fff;border:1.5px solid rgba(255,255,255,.18);border-radius:9px;margin-top:6px;",
    "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}",
    ".cubew-big{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:800;letter-spacing:4px;",
    "text-align:center;color:#fff;background:#0d1015;border-radius:10px;padding:14px;margin:8px 0;}",
    ".cubew-msg{font-size:12.5px;min-height:17px;margin-top:8px;color:#e0553f;}",
    ".cubew-msg.ok{color:#5fd08a;}"
  ].join("");
  function injectCss() {
    if (document.getElementById("cube-wallet-plus-css")) return;
    var s = document.createElement("style");
    s.id = "cube-wallet-plus-css";
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }
  function subjectText(r) {
    if (r.subject === "*") return "All subjects";
    return NAMES[canon(r.subject)] || r.subject || "Subject";
  }
  function openWallet() {
    injectCss();
    var ov = document.createElement("div");
    ov.className = "cubew-ov";
    document.body.appendChild(ov);
    function close() { try { ov.remove(); } catch (e) {} }
    ov.addEventListener("click", function (e) { if (e.target === ov) close(); });

    function showList(note) {
      var list = load();
      var rows = list.length ? list.map(function (r) {
        return '<div class="cubew-row"><div><div>' + esc(subjectText(r)) + (r.cls ? " · " + esc(r.cls) : "") +
          '</div><div class="cubew-code">' + esc(r.code) + '</div></div>' +
          '<button class="cubew-x" data-code="' + esc(r.code) + '">Remove</button></div>';
      }).join("") : '<div class="cubew-p">No codes on this device yet. You will be asked for a code when you open a subject.</div>';
      ov.innerHTML = '<div class="cubew-bx" role="dialog" aria-modal="true">' +
        '<div class="cubew-h">My codes</div>' +
        '<div class="cubew-p">Codes saved on this device. Each one is entered once.</div>' + rows +
        '<div class="cubew-msg ok">' + esc(note || "") + '</div>' +
        '<div class="cubew-btns">' +
          (list.length ? '<button class="cubew-b go" data-act="make">Move codes to another device</button>' : "") +
          '<button class="cubew-b sk" data-act="enter">I have a transfer code</button>' +
          '<button class="cubew-b sk" data-act="close">Close</button>' +
        '</div></div>';
      ov.querySelectorAll(".cubew-x").forEach(function (b) {
        b.addEventListener("click", function () {
          var c = b.getAttribute("data-code");
          save(load().filter(function (r) { return normCode(r.code) !== normCode(c); }));
          showList("Removed " + c + ".");
        });
      });
      ov.querySelector('[data-act="close"]').addEventListener("click", close);
      ov.querySelector('[data-act="enter"]').addEventListener("click", showEnter);
      var mk = ov.querySelector('[data-act="make"]');
      if (mk) mk.addEventListener("click", function () {
        mk.disabled = true;
        mk.textContent = "Making a code…";
        makeTransfer().then(function (d) {
          if (d && d.ok) return showMade(d);
          mk.disabled = false;
          mk.textContent = "Move codes to another device";
          var m = ov.querySelector(".cubew-msg");
          m.className = "cubew-msg";
          m.textContent = (d && d.message) || "Could not make a transfer code.";
        });
      });
    }
    function showMade(d) {
      ov.innerHTML = '<div class="cubew-bx" role="dialog" aria-modal="true">' +
        '<div class="cubew-h">Your transfer code</div>' +
        '<div class="cubew-big">' + esc(d.transfer) + '</div>' +
        '<div class="cubew-p">On your other device, open CUBE, choose any subject and type this code in the code box ' +
        '(or use My codes). It moves your ' + esc(d.count) + ' class code' + (d.count === 1 ? "" : "s") +
        ' and works for 7 days. It holds no names.</div>' +
        '<div class="cubew-btns"><button class="cubew-b sk" data-act="back">Done</button></div></div>';
      ov.querySelector('[data-act="back"]').addEventListener("click", function () { showList(); });
    }
    function showEnter() {
      ov.innerHTML = '<div class="cubew-bx" role="dialog" aria-modal="true">' +
        '<div class="cubew-h">Enter a transfer code</div>' +
        '<div class="cubew-p">Type the code shown on your other device, like K7P-29Q.</div>' +
        '<input class="cubew-in" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="K7P-29Q">' +
        '<div class="cubew-msg"></div>' +
        '<div class="cubew-btns"><button class="cubew-b go" data-act="load">Load my codes</button>' +
        '<button class="cubew-b sk" data-act="back">Back</button></div></div>';
      var input = ov.querySelector(".cubew-in");
      var m = ov.querySelector(".cubew-msg");
      var go = ov.querySelector('[data-act="load"]');
      ov.querySelector('[data-act="back"]').addEventListener("click", function () { showList(); });
      input.addEventListener("keydown", function (e) { if (e.key === "Enter") go.click(); });
      go.addEventListener("click", function () {
        go.disabled = true;
        m.className = "cubew-msg";
        m.textContent = "Loading…";
        loadTransfer(input.value).then(function (d) {
          go.disabled = false;
          if (d && d.ok) {
            showList(d.codes.length ? "Loaded " + d.codes.length + " code" + (d.codes.length === 1 ? "" : "s") + "."
                                    : "That transfer code holds no codes that still work.");
            return;
          }
          m.textContent = (d && d.message) || "That transfer code was not found or has expired.";
        });
      });
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 60);
    }
    showList();
  }

  A.codeFor = codeFor;
  A.recordFor = recordFor;
  A.headers = headers;
  A.qs = qs;
  A.ensure = ensure;
  A.prompt = prompt;
  A.putRecord = putRec;
  A.makeTransfer = makeTransfer;
  A.loadTransfer = loadTransfer;
  A.openWallet = openWallet;
  A.plus = "wallet-v2.0";
})();
