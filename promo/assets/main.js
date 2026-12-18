// 拾光推广页的动效。
// 一天的光：底色随滚动从清晨走到夜晚，右边的太阳（到了夜里是月亮）跟着走。
// 滚动和鼠标移动时只改几个变量，位移都交给 transform / translate，不碰布局。
// 系统要求减少动态效果时，去掉入场和跟随；触屏上没有鼠标可跟，只留滚动那部分。
(() => {
  const root = document.documentElement;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const fine = matchMedia("(hover: hover) and (pointer: fine)");
  const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
  const mix = (a, b, t) => a + (b - a) * t;
  const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const css = (color) => `rgb(${color.map((value) => Math.round(value)).join(" ")})`;

  const sections = [...document.querySelectorAll("main > section[data-sky]")];
  const nav = document.getElementById("nav");
  const orb = document.querySelector(".rail__orb");
  const dots = [...document.querySelectorAll(".rail__dot")];
  const navLinks = [...document.querySelectorAll(".nav__links a")];
  const stage = document.getElementById("stage");
  const hero = document.querySelector(".hero");
  const steps = [...document.querySelectorAll(".step")];
  const shots = [...document.querySelectorAll("#day-screen .shot")];
  const clock = document.querySelector(".day__clock");

  // 每一段的底色：上、中、下
  const SKY = {
    dawn: ["#fce4cf", "#f9eee4", "#fbf7f2"].map(rgb),
    day: ["#fbf7f2", "#fdfaf6", "#faf6f0"].map(rgb),
    noon: ["#f8f0e2", "#f5ead9", "#f8ecdf"].map(rgb),
    dusk: ["#f8d8b6", "#f4c9a7", "#f7dcc1"].map(rgb),
    night: ["#101117", "#15161c", "#1e1f28"].map(rgb),
  };
  // 黄昏进夜里、夜里回到清晨，这两段中间绕一下，别经过一摊灰
  const VIA = {
    "dusk>night": ["#5c3641", "#3d2a39", "#28202c"].map(rgb),
    "night>dawn": ["#2b2633", "#8d5750", "#eaa87f"].map(rgb),
  };
  const INK_DAY = rgb("#1b1b1d");
  const INK_NIGHT = rgb("#f1ece6");
  const NAV_DAY = [252, 248, 243];
  const NAV_NIGHT = [18, 19, 25];

  // ───────────── 位置 ─────────────

  let tops = [];
  let stepTops = [];
  let vh = innerHeight;
  let docH = 1;
  let heroH = 1;
  let railH = 0;
  const measure = () => {
    vh = innerHeight;
    tops = sections.map((element) => element.getBoundingClientRect().top + scrollY);
    stepTops = steps.map((element) => {
      const rect = element.getBoundingClientRect();
      return rect.top + scrollY + rect.height / 2;
    });
    docH = root.scrollHeight;
    heroH = hero.offsetHeight;
    railH = orb.parentElement.offsetHeight;
    // 每个锚点对应它能滚到的位置，避免所有圆点叠在轨道起点。
    dots.forEach((dot, i) => {
      dot.style.top = `${100 * clamp(tops[i] / Math.max(1, docH - vh))}%`;
    });
    tick();
  };

  // ───────────── 夜里的星星 ─────────────

  const canvas = document.querySelector(".stars");
  const context = canvas.getContext("2d");
  let stars = [];
  let night = 0;
  let twinkling = false;
  const sizeStars = () => {
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * ratio);
    canvas.height = Math.round(innerHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    stars = Array.from({ length: 150 }, () => ({
      x: Math.random() * innerWidth,
      y: Math.random() * innerHeight,
      r: 0.4 + Math.random() * 1.3,
      phase: Math.random() * Math.PI * 2,
      speed: 0.4 + Math.random() * 0.9,
    }));
    draw(0);
  };
  const draw = (time) => {
    context.clearRect(0, 0, innerWidth, innerHeight);
    context.fillStyle = "#fff7ea";
    for (const star of stars) {
      context.globalAlpha = reduce.matches ? 0.7 : 0.55 + 0.45 * Math.sin(time * 0.001 * star.speed + star.phase);
      context.beginPath();
      context.arc(star.x, star.y, star.r, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  };
  const twinkle = (time) => {
    draw(time);
    if (night > 0.04 && !reduce.matches) requestAnimationFrame(twinkle);
    else twinkling = false;
  };
  const setNight = (value) => {
    night = value;
    if (value > 0.04 && !twinkling && stars.length) {
      twinkling = true;
      requestAnimationFrame(twinkle);
    }
  };

  // ───────────── 一天的光 ─────────────

  let lastSky = "";
  const paintSky = (mid) => {
    let fromName = sections[0].dataset.sky;
    let toName = fromName;
    let t = 1;
    // 第 k 段的顶头还没进画面时就开始换色，等它的标题走到画面中间，底色已经换好
    for (let k = 1; k < sections.length; k += 1) {
      const start = tops[k] - vh * 0.6;
      const end = tops[k] + vh * 0.1;
      if (mid >= end) {
        fromName = toName = sections[k].dataset.sky;
        continue;
      }
      if (mid > start) {
        toName = sections[k].dataset.sky;
        t = (mid - start) / (end - start);
      }
      break;
    }
    const from = SKY[fromName];
    const to = SKY[toName];
    const via = toName === fromName ? null : VIA[`${fromName}>${toName}`] ?? null;
    const nightAmount = fromName === toName ? Number(fromName === "night") :
      toName === "night" ? t : fromName === "night" ? 1 - t : 0;
    // 保留三位就够了：一样的时候就不用再改样式
    const key = `${fromName}|${toName}|${t.toFixed(3)}`;
    if (key === lastSky) return;
    lastSky = key;
    const stops = [0, 1, 2].map((i) => {
      if (!via) return toName === fromName ? from[i] : from[i].map((value, j) => mix(value, to[i][j], t));
      return t < 0.5 ? from[i].map((value, j) => mix(value, via[i][j], t * 2)) : via[i].map((value, j) => mix(value, to[i][j], (t - 0.5) * 2));
    });
    root.style.setProperty("--sky-a", css(stops[0]));
    root.style.setProperty("--sky-b", css(stops[1]));
    root.style.setProperty("--sky-c", css(stops[2]));
    root.style.setProperty("--night", nightAmount.toFixed(3));
    // 顶栏的底色是慢慢变的，字不跟着慢慢变：两边都在半路时正好是灰底配灰字。过半直接换成另一种
    const nightNow = nightAmount >= 0.5;
    const navInk = nightNow ? INK_NIGHT : INK_DAY;
    root.style.setProperty("--nav-ink", css(navInk));
    root.style.setProperty("--nav-ink-rgb", navInk.join(" "));
    root.style.setProperty("--nav-bg", NAV_DAY.map((value, i) => Math.round(mix(value, NAV_NIGHT[i], nightAmount))).join(" "));
    // 夜里那两段的字色和底色一起换。进夜里要等底色够暗，出夜里要等底色够亮才换回来，两个门槛不一样
    root.classList.toggle("is-night", root.classList.contains("is-night") ? nightAmount >= 0.15 : nightAmount >= 0.5);
    setNight(nightAmount);
  };

  // ───────────── 滚动时更新 ─────────────

  let ticking = false;
  let activeStep = -1;
  let activeSection = "";
  const showStep = (index) => {
    steps.forEach((step, i) => step.classList.toggle("is-active", i === index));
    shots.forEach((shot, i) => {
      shot.classList.toggle("is-on", i === index);
      shot.classList.toggle("is-off", i === activeStep);
    });
    const step = steps[index];
    clock.querySelector(".day__time").textContent = step.dataset.time;
    clock.querySelector(".day__part").textContent = step.dataset.part;
    // 重新触发一次翻转
    clock.classList.remove("is-flip");
    void clock.offsetWidth;
    if (!reduce.matches) clock.classList.add("is-flip");
    activeStep = index;
  };
  const tick = () => {
    ticking = false;
    const y = scrollY;
    const mid = y + vh / 2;
    paintSky(mid);
    if (light.classList.contains("is-lit") && !frame) placeLight();
    nav.classList.toggle("is-stuck", y > 8);

    // 太阳在右边的轨道上走到哪了
    const progress = clamp(y / Math.max(1, docH - vh));
    orb.style.transform = `translateY(${(progress * railH).toFixed(1)}px)`;

    // 走到哪一段了：导航和右边的小圆点亮起来
    let current = 0;
    tops.forEach((top, i) => {
      if (top <= mid) current = i;
    });
    const name = sections[current].dataset.name;
    if (name !== activeSection) {
      activeSection = name;
      dots.forEach((dot) => dot.classList.toggle("is-active", dot.dataset.section === name));
      navLinks.forEach((link) => {
        if (link.getAttribute("href") === `#${name}`) link.setAttribute("aria-current", "true");
        else link.removeAttribute("aria-current");
      });
    }

    // 只让远处的山景随滚动缓慢移动
    if (y < heroH * 1.2) stage.style.setProperty("--hp", clamp(y / (heroH * 0.92)).toFixed(4));

    // 过一天：离画面中线最近的一步是当前这一步（窄屏上没有那台停着的手机，就不用换）
    if (shots.length && shots[0].offsetParent) {
      let nearest = -1;
      let best = Infinity;
      stepTops.forEach((top, i) => {
        const distance = Math.abs(top - mid);
        if (distance < best) {
          best = distance;
          nearest = i;
        }
      });
      if (nearest >= 0 && best < vh && nearest !== activeStep) showStep(nearest);
    }
  };
  const requestTick = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(tick);
  };
  addEventListener("scroll", requestTick, { passive: true });
  addEventListener("resize", () => {
    sizeStars();
    measure();
  });
  // 图片和字体加载完，各段的高度会变
  new ResizeObserver(() => measure()).observe(document.body);
  document.fonts?.ready.then(measure);

  // ───────────── 入场 ─────────────

  const showAll = () => document.querySelectorAll("[data-reveal]").forEach((element) => element.classList.add("in"));
  if (!("IntersectionObserver" in window) || reduce.matches) {
    showAll();
    document.querySelector(".download").classList.add("in");
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("in");
          io.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.05 },
    );
    document.querySelectorAll("[data-reveal]").forEach((element) => io.observe(element));
    // 下载那一段的日头：进来时升起，离开再落回去
    const download = document.querySelector(".download");
    new IntersectionObserver((entries) => download.classList.toggle("in", entries[0].isIntersecting), { threshold: 0.2 }).observe(download);
  }

  // ───────────── 跟随鼠标（只在有鼠标、并且系统允许动态效果时） ─────────────

  // 在透明画布上一次性画出日光、细砂和零星的浮尘。移动时只平移整张纹理。
  const light = hero.querySelector(".sunlight");
  const drawLight = () => {
    const size = 620;
    light.width = light.height = size;
    const ctx = light.getContext("2d");
    const radius = size / 2;
    const glow = ctx.createRadialGradient(radius, radius, 0, radius, radius, radius);
    glow.addColorStop(0, "rgba(255, 255, 224, .82)");
    glow.addColorStop(.18, "rgba(255, 239, 179, .66)");
    glow.addColorStop(.39, "rgba(255, 186, 104, .4)");
    glow.addColorStop(.65, "rgba(255, 169, 100, .16)");
    glow.addColorStop(1, "rgba(255, 177, 112, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, size, size);
    const grain = ctx.getImageData(0, 0, size, size);
    for (let i = 3; i < grain.data.length; i += 4) {
      grain.data[i] *= .55 + Math.random() * .9;
    }
    ctx.putImageData(grain, 0, 0);
    ctx.fillStyle = "#fffdf0";
    for (let i = 0; i < 850; i++) {
      const angle = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius;
      ctx.globalAlpha = (1 - r / radius) * .95;
      ctx.beginPath();
      ctx.arc(radius + Math.cos(angle) * r, radius + Math.sin(angle) * r, .4 + Math.random() ** 4 * 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  let x, y, tx, ty, frame, lastTime;
  const placeLight = () => {
    light.style.transform = `translate3d(${x}px, ${y + scrollY}px, 0) translate(-50%, -50%)`;
  };
  const glide = (time) => {
    // 以时间算缓动，避免高刷新率下光斑突然加速。
    const t = 1 - Math.exp(-Math.max(0, time - lastTime) / 95);
    lastTime = time;
    x = mix(x, tx, t);
    y = mix(y, ty, t);
    placeLight();
    frame = Math.abs(x - tx) + Math.abs(y - ty) > .25 ? requestAnimationFrame(glide) : 0;
  };
  const fade = () => {
    light.classList.remove("is-lit");
    cancelAnimationFrame(frame);
    frame = 0;
  };
  hero.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse" || !fine.matches || reduce.matches) return;
    tx = event.clientX;
    ty = event.clientY;
    if (!light.classList.contains("is-lit")) {
      if (x === undefined) drawLight();
      x = tx;
      y = ty;
      light.classList.add("is-lit");
    }
    if (!frame) {
      lastTime = performance.now();
      frame = requestAnimationFrame(glide);
    }
  }, { passive: true });
  hero.addEventListener("pointerleave", fade);
  addEventListener("blur", fade);
  fine.addEventListener("change", fade);

  const follow = () => {
    // 卡片朝着鼠标那边倾斜，亮光跟着鼠标走
    document.querySelectorAll("[data-tilt]").forEach((card) => {
      card.addEventListener("pointermove", (event) => {
        if (!fine.matches || reduce.matches || event.pointerType !== "mouse") return;
        const rect = card.getBoundingClientRect();
        const px = clamp((event.clientX - rect.left) / rect.width);
        const py = clamp((event.clientY - rect.top) / rect.height);
        card.style.transitionDuration = "0.24s";
        card.style.setProperty("--rx", `${((0.5 - py) * 4).toFixed(2)}deg`);
        card.style.setProperty("--ry", `${((px - 0.5) * 5).toFixed(2)}deg`);
        card.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`);
        card.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`);
      });
      card.addEventListener("pointerleave", () => {
        card.style.transitionDuration = "";
        card.style.setProperty("--rx", "0deg");
        card.style.setProperty("--ry", "0deg");
      });
    });
  };
  follow();
  reduce.addEventListener("change", () => {
    fade();
    if (reduce.matches) showAll();
    measure();
  });

  // ───────────── 窄屏上的菜单 ─────────────

  const toggle = document.querySelector(".nav__toggle");
  const menu = document.getElementById("menu");
  const setMenu = (open) => {
    toggle.setAttribute("aria-expanded", String(open));
    menu.hidden = !open;
  };
  toggle.addEventListener("click", () => setMenu(toggle.getAttribute("aria-expanded") !== "true"));
  menu.addEventListener("click", (event) => {
    if (event.target.closest("a")) setMenu(false);
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") setMenu(false);
  });

  sizeStars();
  measure();
})();
