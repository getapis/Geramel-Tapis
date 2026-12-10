(() => {
  const cfg = window.GIP_CONFIG || {};
  const hasSupabase = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey);
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- Nav: shrink on scroll, progress bar, active link ---------- */
  const nav = document.getElementById("nav");
  const progressBar = nav.querySelector(".scroll-progress");
  const logList = document.querySelector(".log-list");
  let ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      const y = window.scrollY;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      nav.classList.toggle("scrolled", y > 30);
      progressBar.style.setProperty("--progress", max > 0 ? (y / max).toFixed(4) : 0);
      if (logList) {
        // Timeline line fills as the experience list scrolls past the middle of the screen
        const r = logList.getBoundingClientRect();
        const p = Math.min(1, Math.max(0, (window.innerHeight * 0.6 - r.top) / r.height));
        logList.style.setProperty("--line-progress", p.toFixed(4));
      }
      ticking = false;
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Highlight the nav link for the section in the middle of the screen;
  // sections without a link (hero, contact) clear the highlight.
  const navLinks = [...document.querySelectorAll(".nav-links a")];
  const sectionObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      navLinks.forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#" + entry.target.id));
    });
  }, { rootMargin: "-45% 0px -50% 0px" });
  document.querySelectorAll("main > section[id]").forEach((s) => sectionObserver.observe(s));

  /* ---------- Mobile menu ---------- */
  const navToggle = document.getElementById("navToggle");
  const mobilePanel = document.getElementById("mobilePanel");
  function setMenu(open) {
    if (open) mobilePanel.style.top = nav.getBoundingClientRect().bottom + "px";
    mobilePanel.classList.toggle("open", open);
    document.body.classList.toggle("menu-open", open);
    navToggle.setAttribute("aria-expanded", String(open));
    navToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  }
  navToggle.addEventListener("click", () => setMenu(!mobilePanel.classList.contains("open")));
  mobilePanel.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setMenu(false)));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") setMenu(false); });
  window.addEventListener("resize", () => { if (window.innerWidth > 1250) setMenu(false); });

  /* ---------- Scroll reveals ---------- */
  const revealObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add("visible");
        revealObserver.unobserve(entry.target);
      }
    });
  }, { threshold: 0.12, rootMargin: "0px 0px -40px 0px" });
  function observeReveals(root = document) {
    root.querySelectorAll(".reveal:not(.visible)").forEach((el) => revealObserver.observe(el));
  }
  observeReveals();

  // Tool chips cascade in one after another
  document.querySelectorAll(".toolkit-group").forEach((group) => {
    group.querySelectorAll(".tool-chip").forEach((chip, i) => chip.style.setProperty("--i", i));
  });

  /* ---------- Hero stat count-up ---------- */
  function countUp(el) {
    const target = Number(el.dataset.count);
    const suffix = el.dataset.suffix || "";
    if (reduceMotion || !target) return;
    const duration = 1400;
    const start = performance.now();
    el.textContent = "0" + suffix;
    function frame(now) {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = Math.round(target * eased) + suffix;
      if (t < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  // Start after the hero's entrance animation reaches the stats
  setTimeout(() => document.querySelectorAll(".stat-num[data-count]").forEach(countUp), 1100);

  /* ---------- Services cards: spotlight follows the cursor ---------- */
  document.querySelectorAll(".set-card").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - r.left}px`);
      card.style.setProperty("--my", `${e.clientY - r.top}px`);
    });
  });

  /* ---------- Systems visuals: build dots, play only while on screen ---------- */
  const dots = document.querySelector(".viz-dots");
  if (dots) {
    const lit = [2, 5, 9, 12, 14, 19, 21, 22, 27, 30];
    for (let i = 0; i < 32; i++) {
      const d = document.createElement("i");
      const k = lit.indexOf(i);
      if (k > -1) { d.className = "on"; d.style.setProperty("--i", k); }
      dots.appendChild(d);
    }
  }
  const vizObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => entry.target.classList.toggle("play", entry.isIntersecting));
  });
  document.querySelectorAll(".sys-viz").forEach((v) => vizObserver.observe(v));

  /* ---------- Supabase helpers (plain fetch: no library needed here) ---------- */
  function sbFetch(path, options = {}) {
    return fetch(`${cfg.supabaseUrl}/rest/v1/${path}`, {
      ...options,
      headers: {
        apikey: cfg.supabaseAnonKey,
        Authorization: `Bearer ${cfg.supabaseAnonKey}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    });
  }

  /* ---------- Testimonials: published rows from Supabase replace the fallback ---------- */
  async function loadTestimonials() {
    const grid = document.getElementById("quoteGrid");
    if (!hasSupabase || !grid) return;
    try {
      const res = await sbFetch("testimonials?select=context,quote,attribution&published=eq.true&order=sort_order.asc,created_at.asc");
      if (!res.ok) return;
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length === 0) return;
      const frag = document.createDocumentFragment();
      rows.forEach((row, i) => {
        const card = document.createElement("div");
        card.className = "quote-card reveal" + (i % 2 ? " reveal-d1" : "");
        const ctx = document.createElement("div");
        ctx.className = "quote-context";
        ctx.textContent = row.context || "";
        const text = document.createElement("p");
        text.className = "quote-text";
        text.textContent = row.quote;
        const attr = document.createElement("div");
        attr.className = "quote-attr";
        attr.textContent = "— " + (row.attribution || "Gym Owner, Australia");
        if (row.context) card.append(ctx);
        card.append(text, attr);
        frag.append(card);
      });
      const wasVisible = grid.querySelector(".quote-card.visible");
      grid.replaceChildren(frag);
      if (wasVisible) grid.querySelectorAll(".reveal").forEach((el) => el.classList.add("visible"));
      else observeReveals(grid);
    } catch (_) { /* keep the static testimonials */ }
  }
  loadTestimonials();

  /* ---------- Contact form: Supabase (record) + Formspree (email alert) ---------- */
  const form = document.getElementById("contact-form");
  if (!form) return;
  const pillar = form.querySelector("select");
  const markEmpty = () => pillar.classList.toggle("empty", !pillar.value);
  pillar.addEventListener("change", markEmpty);
  markEmpty();
  const btn = document.getElementById("submit-btn");
  const btnLabel = btn.querySelector(".btn-label");
  const successBox = document.getElementById("fs-success");
  const errorBox = document.getElementById("fs-error");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    successBox.classList.remove("show");
    errorBox.classList.remove("show");
    if (!form.reportValidity()) return;

    const data = new FormData(form);
    const honeypot = (data.get("_gotcha") || "").toString();
    btn.disabled = true;
    btnLabel.textContent = "Sending...";

    function done() {
      form.reset();
      markEmpty();
      form.hidden = true;
      successBox.classList.add("show");
      successBox.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    }
    if (honeypot) { done(); return; } // a bot filled the hidden field: pretend it worked

    const jobs = [];
    if (hasSupabase) {
      jobs.push(sbFetch("rpc/submit_lead", {
        method: "POST",
        body: JSON.stringify({
          p_name: data.get("name"),
          p_email: data.get("email"),
          p_gym: data.get("gym") || null,
          p_pillar: data.get("pillar") || null,
          p_message: data.get("message"),
          p_website: honeypot,
          p_page: location.href.split("?")[0]
        })
      }).then((r) => { if (!r.ok) throw new Error("supabase " + r.status); }));
    }
    if (cfg.formspreeUrl) {
      jobs.push(fetch(cfg.formspreeUrl, {
        method: "POST",
        body: data,
        headers: { Accept: "application/json" }
      }).then((r) => { if (!r.ok) throw new Error("formspree " + r.status); }));
    }

    const results = await Promise.allSettled(jobs);
    if (results.some((r) => r.status === "fulfilled")) {
      done();
    } else {
      errorBox.classList.add("show");
      btn.disabled = false;
      btnLabel.textContent = "Send message";
    }
  });
})();

/* ---------- Videos: big play button, only one plays at a time ---------- */
(() => {
  const films = [...document.querySelectorAll("video.film")];
  films.forEach((v) => {
    const frame = v.closest(".film-frame");
    v.removeAttribute("controls");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "film-play";
    btn.setAttribute("aria-label", "Play video with sound");
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>';
    frame.appendChild(btn);
    btn.addEventListener("click", () => { v.controls = true; v.play(); });
    v.addEventListener("play", () => {
      frame.classList.add("playing");
      films.forEach((o) => { if (o !== v) o.pause(); });
    });
    v.addEventListener("ended", () => { frame.classList.remove("playing"); v.controls = false; v.load(); });
  });
})();
