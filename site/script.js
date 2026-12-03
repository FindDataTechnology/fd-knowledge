/* 知库官网 · 知识流可视化
   One authored moment: a write lands as amber, then dissolves into the map.
   Reduced-motion users get the still map & a full list, no cycle. */
(function () {
  "use strict";

  var sky = document.getElementById("sky");
  var digestList = document.getElementById("digestList");

  var REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var NS = "http://www.w3.org/2000/svg";
  var svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 1200 780");
  svg.setAttribute("aria-hidden", "true");
  svg.style.position = "absolute";
  svg.style.inset = "0";
  svg.style.width = "100%";
  svg.style.height = "100%";
  sky.appendChild(svg);

  /* ── star cloud background ──────────────────────────── */
  function star(x, y, r, o) {
    var c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", x); c.setAttribute("cy", y);
    c.setAttribute("r", r);
    c.setAttribute("fill", "#4fd0d8");
    c.setAttribute("opacity", o);
    svg.insertBefore(c, svg.firstChild);
  }
  var STARS = [
    [90, 80, 1.3, 0.22], [160, 200, 1.1, 0.12], [90, 340, 1.1, 0.10], [220, 110, 1.4, 0.14],
    [380, 60, 1.2, 0.12], [500, 140, 1.1, 0.12], [660, 90, 1.3, 0.16], [820, 120, 1.1, 0.14],
    [1010, 100, 1.2, 0.14], [1100, 260, 1.1, 0.16], [1130, 490, 1.4, 0.12], [1090, 690, 1.1, 0.12],
    [850, 730, 1.3, 0.14], [600, 720, 1.1, 0.12], [330, 700, 1.2, 0.12], [90, 620, 1.2, 0.14],
    [50, 460, 1.2, 0.10], [740, 420, 1.2, 0.2], [940, 380, 1.0, 0.18], [1180, 60, 1.2, 0.10]
  ];
  for (var i = 0; i < STARS.length; i++) star(STARS[i][0], STARS[i][1], STARS[i][2], STARS[i][3]);

  /* ── OKF concept graph map ──────────────────────────── */
  var CX = 640, CY = 390;

  function circle(x, y, r, fill, stroke, dash) {
    var c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", r);
    c.setAttribute("fill", fill);
    if (stroke) {
      c.setAttribute("stroke", stroke);
      c.setAttribute("stroke-width", 1.4);
      if (dash) c.setAttribute("stroke-dasharray", dash);
    }
    svg.appendChild(c);
    return c;
  }

  function line(x1, y1, x2, y2, stroke, dash, w) {
    var l = document.createElementNS(NS, "line");
    l.setAttribute("x1", x1); l.setAttribute("y1", y1);
    l.setAttribute("x2", x2); l.setAttribute("y2", y2);
    l.setAttribute("stroke", stroke);
    l.setAttribute("stroke-width", w || 1);
    if (dash) l.setAttribute("stroke-dasharray", dash);
    svg.insertBefore(l, svg.children[STARS.length]);
    return l;
  }

  function label(x, y, text, size, fill, anchor) {
    var t = document.createElementNS(NS, "text");
    t.setAttribute("x", x); t.setAttribute("y", y);
    t.setAttribute("text-anchor", anchor || "middle");
    t.setAttribute("font-family", "IBM Plex Mono, monospace");
    t.setAttribute("font-size", size || 13);
    t.setAttribute("fill", fill || "#b6ac97");
    t.setAttribute("letter-spacing", "0.08em");
    t.textContent = text;
    svg.appendChild(t);
    return t;
  }

  /* concentric rings for spaces/types */
  circle(CX, CY, 270, "none", "#269fa8", "2 6");
  circle(CX, CY, 200, "none", "#269fa8");
  circle(CX, CY, 130, "none", "#269fa8");
  circle(CX, CY, 70, "none", "#8f6a2e", "2 6");

  /* Central concept (current focus) */
  circle(CX, CY, 15, "#e8b45e", null);
  circle(CX, CY, 24, "none", "#e8b45e", "2 4");
  label(CX, CY + 44, "current focus · query", 13.5, "#e8b45e");

  /* Orbiting concepts by type */
  var NODES = [
    { x: CX - 130, y: CY - 96, r: 6, kind: "decision", name: "Decision" },
    { x: CX + 130, y: CY + 96, r: 6, kind: "howto", name: "Howto" },
    { x: CX - 200, y: CY + 10, r: 5.5, kind: "reference", name: "Reference" },
    { x: CX + 200, y: CY - 10, r: 5.5, kind: "explanation", name: "Explanation" },
    { x: CX - 270, y: CY - 40, r: 4.5, kind: "note", name: "Note" },
    { x: CX + 270, y: CY + 40, r: 4.5, kind: "moc", name: "MOC" },
    { x: CX - 100, y: CY + 200, r: 4.5, kind: "runbook", name: "Runbook" },
    { x: CX + 100, y: CY - 200, r: 4.5, kind: "tutorial", name: "Tutorial" },
  ];
  var nodeEls = [];
  for (var j = 0; j < NODES.length; j++) {
    var n = NODES[j];
    line(CX, CY, n.x, n.y, "#269fa8", "1 6", 0.9);
    var fill = "#4fd0d8";
    var el = circle(n.x, n.y, n.r, fill, "#070c17", null);
    circle(n.x, n.y, n.r + 6, "none", "#4fd0d8", "2 4");
    label(n.x, n.y + n.r + 14, n.name, 11.5, "#b6ac97");
    nodeEls.push({ el: el, x: n.x, y: n.y, r: n.r, name: n.name });
  }

  /* supersede arc between old and new concept */
  var oldNode = circle(CX + 150, CY - 160, 4, "#5a5345", null);
  circle(CX + 150, CY - 160, 9, "none", "#5a5345", "2 4");
  label(CX + 150, CY - 190, "v1 · superseded", 11, "#7d7663");
  var newNode = circle(CX + 180, CY - 120, 6, "#e8b45e", null);
  circle(CX + 180, CY - 120, 12, "none", "#e8b45e", "2 4");
  label(CX + 180, CY - 96, "v2 · current", 11.5, "#e8b45e");

  var arcPath = "M " + (CX + 150) + " " + (CY - 150) + " Q " + (CX + 175) + " " + (CY - 150) + " " + (CX + 180) + " " + (CY - 132);
  var arc = document.createElementNS(NS, "path");
  arc.setAttribute("d", arcPath);
  arc.setAttribute("fill", "none");
  arc.setAttribute("stroke", "#8f6a2e");
  arc.setAttribute("stroke-width", 1.4);
  arc.setAttribute("stroke-dasharray", "4 3");
  svg.appendChild(arc);

  /* supersede chain hover lights */
  function supHover(on) {
    arc.setAttribute("opacity", on ? 1 : 1);
    arc.setAttribute("stroke", on ? "#e8b45e" : "#8f6a2e");
    arc.setAttribute("stroke-width", on ? 2.4 : 1.4);
    if (on) {
      oldNode.setAttribute("fill", "#b6ac97");
      newNode.setAttribute("r", 9);
    } else {
      oldNode.setAttribute("fill", "#5a5345");
      newNode.setAttribute("r", 6);
    }
  }
  [newNode, oldNode, arc].forEach(function (el) {
    el.addEventListener("mouseenter", function () { supHover(true); });
    el.addEventListener("mouseleave", function () { supHover(false); });
  });

  /* ── digest flow ────────────────────────────────────── */
  var CURATED = [
    { t: "Deploy target moved to node-b (node-a retired)", kind: "live", tag: "Decision → superseded" },
    { t: "Runbook: migration-node-b added", kind: "live", tag: "Runbook" },
    { t: "Howto: zero-downtime deploy updated", kind: "cyan", tag: "Howto" },
    { t: "Reference: capacity-node-b published", kind: "cyan", tag: "Reference" },
    { t: "MOC: infrastructure map rebuilt", kind: "cyan", tag: "MOC" },
    { t: "Search: deploy target → node-b (trigram hit)", kind: "cyan", tag: "FTS5" },
    { t: "Attestation: bundle.concept-count = 42", kind: "cyan", tag: "attest" },
  ];

  function push(entry) {
    if (!digestList) return;
    var li = document.createElement("li");
    li.className = "is-" + entry.kind;
    li.innerHTML = "<strong>" + entry.tag + "</strong>  " + entry.t;
    digestList.insertBefore(li, digestList.firstChild);
    while (digestList.children.length > 7) digestList.removeChild(digestList.lastChild);
  }

  if (!REDUCED) {
    var k = 0;
    var step = function () { push(CURATED[k % CURATED.length]); k++; };
    step();
    setInterval(function () {
      step();
      /* amber flash on the map — one authored moment */
      var flash = circle(CX, CY, 10, "#e8b45e");
      flash.setAttribute("opacity", 0.55);
      var flashLine = line(CX, CY, CX + 90, CY - 70, "#e8b45e", null, 1.2);
      flashLine.setAttribute("opacity", 0.5);
      var anim1 = flash.animate(
        [{ opacity: 0.55, transform: "scale(1.05)" }, { opacity: 0, transform: "scale(1.55)" }],
        { duration: 900, iterations: 1, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
      );
      flashLine.animate(
        [{ opacity: 0.55 }, { opacity: 0 }],
        { duration: 900, iterations: 1, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
      );
      anim1.onfinish = function () { sky.removeChild(flash); sky.removeChild(flashLine); };
    }, 7000);
  } else {
    for (var m = 0; m < CURATED.length; m++) push(CURATED[m]);
  }

  /* ── node hover enlarge ──────────────────────────────── */
  for (var h = 0; h < nodeEls.length; h++) {
    (function (n) {
      n.el.addEventListener("mouseenter", function () {
        n.el.setAttribute("r", n.r + 2);
      });
      n.el.addEventListener("mouseleave", function () {
        n.el.setAttribute("r", n.r);
      });
    })(nodeEls[h]);
  }
})();