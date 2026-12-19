// Live front-page cover, drawn with WebGL2 behind the cover text.
//
// Layer 1: the measured impulse response of channel blue_1 (element 1),
// with its delay drift, delay across and time down, scrolling in real time. The texture is made
// by tools/cover/make_texture.py; the constants below must match it.
// Layer 2: acoustic rays from a source in a deep-water sound channel (Munk
// sound-speed profile), with pulses that travel along the rays at their
// travel time, so the rays that run faster pull ahead and the pulses form the
// time front. The source depth drifts, and the GPU interpolates between ray
// traces taken RETRACE_S apart, so the rays move smoothly.
//
// Without WebGL2 the static cover image stays. With reduced motion requested,
// one still frame is drawn. Drawing pauses while the cover is off screen or
// the tab is hidden.
(() => {
  'use strict';

  const script = document.currentScript;
  const cover = document.querySelector('.td-cover-block');
  if (!cover || !script) return;

  // Texture (tools/cover/make_texture.py)
  const IR_ROWS_PER_S = 24.4140625; // 48.828125 Hz / 2
  const IR_ROWS = 1276;
  const WINDOW_S = 45; // seconds of channel shown over the cover height

  // Colormap of the static cover image (featured-background.png), 64 levels
  const LUT = '163655 1a3959 1d3d5e 1f4162 224466 24486a 284c6f 2b4f73 2d5476 305878 335d7b 36617e 396681 3c6a83 406f85 43748a 47788f 4a7e93 4e8297 51889c 558ca1 5892a5 5f95a6 6599a8 6b9ca8 71a0aa 77a3ab 7ea7ac 84aaad 8daba9 96aca4 a0aea0 a9af9b b2b096 bcb192 c6b28d c6af85 c6ad7e c6ab76 c6a86d c6a666 c6a45e c6a156 c49d53 c39951 c3944e c2904b c18c49 c08847 bf8444 be8042 bd7c40 bc793e bc753c bb723a ba6e39 b96b36 b86638 b76239 b65d3b b5593c b5553e b45040 b34b40';

  // Ocean and rays
  const DEPTH = 5000; // [m]
  const RANGE = 100e3; // [m], on a landscape screen; less on a narrow one
  const DS = 200; // ray arc step [m]
  const NRAYS = 25;
  const NPTS = 300; // points per ray on a fixed range grid
  const RETRACE_S = 0.5;
  const SPEEDUP = 3.5; // acoustic seconds per screen second
  const GAP = 22; // acoustic seconds between pulses
  const TAIL = 1.2; // pulse tail [acoustic s]
  // The rays differ in speed by under 2%, which on screen is a single bar.
  // The pulses therefore use each ray's travel time relative to C_REF,
  // stretched by TIME_STRETCH: t = r / C_REF + TIME_STRETCH (tau - r / C_REF).
  // The ray paths and the order of arrival stay as computed.
  const C_REF = 1500; // [m/s], sound speed on the channel axis
  const TIME_STRETCH = 8;
  const MARGIN = 0.06; // bottom margin and least top margin, fraction of height
  const FRAME_MS = 1000 / 30;

  const canvas = document.createElement('canvas');
  canvas.className = 'cover-live';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) return;

  // ------------------------------------------------------------ ray tracing
  const cMunk = (z) => {
    const eta = (2 * (z - 1300)) / 1300;
    return 1500 * (1 + 0.00737 * (eta + Math.exp(-eta) - 1));
  };
  const dcDz = (z) => {
    const eta = (2 * (z - 1300)) / 1300;
    return ((1500 * 0.00737 * (1 - Math.exp(-eta))) * 2) / 1300;
  };

  // One ray to range rmax, resampled on NPTS ranges: unfolded depth z,
  // travel time tau, and whether it hit the surface or the bottom. The ray is
  // traced in unfolded depth: the path is smooth there, so resampling it and
  // interpolating between traces keeps the reflection points exact. The
  // vertex shader folds it back (mirrored copies, clipped to the water).
  // Midpoint steps end exactly on the surface or the bottom, where the sign
  // of the sound-speed gradient flips; a step across it made the ray's shape
  // jump as the source moved.
  function trace(zs, theta, rmax) {
    const c0 = cMunk(zs);
    const xi = Math.cos(theta) / c0; // ray parameter, constant in a layered ocean
    let zeta = Math.sin(theta) / c0; // in unfolded depth
    let r = 0, zu = zs, tau = 0, hit = false;
    const R = [0], Z = [zs], T = [0];
    while (r < rmax && R.length < 1500) {
      // mirror cell the ray moves in: depth = sgn * (zu - base)
      const cell = zeta > 0 ? Math.floor(zu / DEPTH) : Math.ceil(zu / DEPTH) - 1;
      const even = ((cell % 2) + 2) % 2 === 0;
      const base = even ? cell * DEPTH : (cell + 1) * DEPTH, sgn = even ? 1 : -1;
      const edge = zeta > 0 ? (cell + 1) * DEPTH : cell * DEPTH;
      const deriv = (zu_, zeta_) => {
        const z = Math.min(Math.max(sgn * (zu_ - base), 0), DEPTH), c = cMunk(z);
        return [c * xi, c * zeta_, (-sgn * dcDz(z)) / (c * c), 1 / c];
      };
      const a = deriv(zu, zeta);
      let ds = DS, stop = false;
      if (a[1] !== 0 && (edge - zu) / a[1] < ds) { ds = Math.max((edge - zu) / a[1], 1e-3); stop = true; }
      const b = deriv(zu + 0.5 * ds * a[1], zeta + 0.5 * ds * a[2]);
      r += ds * b[0];
      zeta += ds * b[2];
      zu = stop ? edge : zu + ds * b[1];
      tau += ds * b[3];
      if (zu < 0 || zu > DEPTH) hit = true;
      R.push(r); Z.push(zu); T.push(r / C_REF + TIME_STRETCH * (tau - r / C_REF));
    }
    const z2 = new Float32Array(NPTS), t2 = new Float32Array(NPTS);
    let j = 0;
    for (let i = 0; i < NPTS; i++) {
      const ri = (rmax * i) / (NPTS - 1);
      while (j + 2 < R.length && R[j + 1] < ri) j++;
      const f = R[j + 1] > R[j] ? Math.min(1, Math.max(0, (ri - R[j]) / (R[j + 1] - R[j]))) : 0;
      z2[i] = Z[j] + f * (Z[j + 1] - Z[j]);
      t2[i] = T[j] + f * (T[j + 1] - T[j]);
    }
    return { z: z2, tau: t2, hit };
  }

  // Each ray keeps a fixed ray parameter xi = cos(theta0) / cMax, so its
  // cycle distance does not change while the source moves. A changing
  // launch angle would change the cycle distance of the rays that hit the
  // surface and bottom, and their far parts would swing up and down.
  const HALF = (15 * Math.PI) / 180; // launch half-angle at the source depth of the highest sound speed
  const C_MAX = Math.max(cMunk(1300 - 800), cMunk(1300 + 800)); // [m/s], over the source depths

  function raySet(t, rmax) {
    const zs = 1300 + 800 * Math.sin((2 * Math.PI * t) / 97);
    const rays = [];
    for (let k = 0; k < NRAYS; k++) {
      const th0 = -HALF + (2 * HALF * k) / (NRAYS - 1);
      const xi = Math.cos(th0) / C_MAX;
      const th = Math.acos(Math.min(1, xi * cMunk(zs))) * (th0 < 0 ? -1 : 1);
      rays.push(trace(zs, th, rmax));
    }
    return rays;
  }

  // Ribbon triangles between ray sets a and b, in pixels.
  // Vertex: posA(2) posB(2) side tauA tauB kindA kindB = 9 floats.
  const FLOATS = 9;
  function buildRays(a, b, w, h, hw, rmax) {
    const [m, depthPx] = water();
    const sx = w / rmax, sy = depthPx / DEPTH;
    const out = new Float32Array(NRAYS * (NPTS - 1) * 6 * FLOATS);
    let zMax = DEPTH; // largest |unfolded depth|, sets the number of mirror images
    const xa = new Float32Array(NPTS * 2), xb = new Float32Array(NPTS * 2);
    const na = new Float32Array(NPTS * 2), nb = new Float32Array(NPTS * 2);
    const fill = (ray, xy, n) => {
      for (let i = 0; i < NPTS; i++) {
        xy[2 * i] = (rmax * i * sx) / (NPTS - 1);
        xy[2 * i + 1] = m + ray.z[i] * sy;
      }
      for (let i = 0; i < NPTS; i++) {
        const p = Math.max(0, i - 1), q = Math.min(NPTS - 1, i + 1);
        const dx = xy[2 * q] - xy[2 * p], dy = xy[2 * q + 1] - xy[2 * p + 1];
        const l = Math.hypot(dx, dy) || 1;
        n[2 * i] = (-dy / l) * hw;
        n[2 * i + 1] = (dx / l) * hw;
      }
    };
    let o = 0;
    for (let k = 0; k < NRAYS; k++) {
      const ra = a[k], rb = b[k];
      fill(ra, xa, na);
      fill(rb, xb, nb);
      for (let i = 0; i < NPTS; i++) zMax = Math.max(zMax, Math.abs(ra.z[i]), Math.abs(rb.z[i]));
      const ka = ra.hit ? 0 : 1, kb = rb.hit ? 0 : 1;
      const put = (i, s) => {
        out[o++] = xa[2 * i] + s * na[2 * i]; out[o++] = xa[2 * i + 1] + s * na[2 * i + 1];
        out[o++] = xb[2 * i] + s * nb[2 * i]; out[o++] = xb[2 * i + 1] + s * nb[2 * i + 1];
        out[o++] = s; out[o++] = ra.tau[i]; out[o++] = rb.tau[i]; out[o++] = ka; out[o++] = kb;
      };
      for (let i = 0; i < NPTS - 1; i++) {
        put(i, -1); put(i, 1); put(i + 1, -1);
        put(i, 1); put(i + 1, 1); put(i + 1, -1);
      }
    }
    nImages = Math.ceil(zMax / (2 * DEPTH)) + 1;
    return out;
  }

  // ---------------------------------------------------------------- shaders
  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  const irProg = program(`#version 300 es
    out vec2 uv;
    void main() {
      vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
      uv = vec2(p.x, 1.0 - p.y);  // y = 0 at the top of the screen
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`, `#version 300 es
    precision highp float;
    in vec2 uv;  // x: delay, y: 0 at the top
    uniform sampler2D ir, lut;
    uniform float start, span;  // texture rows, normalized
    out vec4 color;
    void main() {
      float v = texture(ir, vec2(uv.x, start + uv.y * span)).r;
      color = vec4(texture(lut, vec2((v * 63.0 + 0.5) / 64.0, 0.5)).rgb, 1.0);
    }`);

  const rayProg = program(`#version 300 es
    layout(location = 0) in vec2 posA;
    layout(location = 1) in vec2 posB;
    layout(location = 2) in float side;
    layout(location = 3) in vec2 tau2;
    layout(location = 4) in vec2 kind2;
    uniform vec2 size;
    uniform float blend;
    uniform float top, depthPx;  // water column on screen [px]
    uniform int images;          // mirror images on each side of the water
    out float vSide, vTau, vKind, vY;
    void main() {
      vec2 p = mix(posA, posB, blend);
      // Instance i draws the mirror image z = sign * zu + 2 k DEPTH of the
      // unfolded ray; the fragment shader keeps the part inside the water.
      float sgn = (gl_InstanceID % 2 == 0) ? 1.0 : -1.0;
      float k = float(gl_InstanceID / 2 - images);
      p.y = top + sgn * (p.y - top) + 2.0 * k * depthPx;
      vY = p.y;
      vSide = side;
      vTau = mix(tau2.x, tau2.y, blend);
      vKind = mix(kind2.x, kind2.y, blend);
      vec2 ndc = p / size * 2.0 - 1.0;
      gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
    }`, `#version 300 es
    precision highp float;
    in float vSide, vTau, vKind, vY;
    uniform float now, gap, tail, halfWidth, line, top, depthPx;
    out vec4 color;
    void main() {
      if (vY < top || vY > top + depthPx) discard;  // outside the water
      float d = abs(vSide) * halfWidth;  // distance from the ray [px]
      float core = clamp(line - d, 0.0, 1.0);
      vec3 c = mix(vec3(0.55, 0.62, 0.70) * 0.16, vec3(0.80, 0.75, 0.62) * 0.24, vKind) * core;
      float pulse = 0.0;
      for (int k = 0; k < 5; k++) {
        float x = now - float(k) * gap - vTau;  // 0 at the head
        if (x >= 0.0 && x < tail) pulse = max(pulse, 1.0 - x / tail);
      }
      float glow = exp(-d * d / (line * line * 4.0)) * pulse * pulse;
      c += vec3(1.0, 0.85, 0.6) * glow * mix(0.6, 1.2, vKind);
      color = vec4(c, 1.0);
    }`);

  // ---------------------------------------------------------------- textures
  const lutTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, lutTex);
  const lut = new Uint8Array(64 * 4);
  LUT.split(' ').forEach((hex, i) => {
    for (let c = 0; c < 3; c++) lut[4 * i + c] = parseInt(hex.slice(2 * c, 2 * c + 2), 16);
    lut[4 * i + 3] = 255;
  });
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 64, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const irTex = gl.createTexture();
  let irReady = false;
  const img = new Image();
  img.onload = () => {
    gl.bindTexture(gl.TEXTURE_2D, irTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    // Play forward, then backward: the loop has no seam.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    irReady = true;
    start();
  };
  img.src = script.dataset.texture;

  // ---------------------------------------------------------------- drawing
  const vbuf = gl.createBuffer();
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbuf);
  const stride = FLOATS * 4;
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 20);
  gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 28);
  gl.bindVertexArray(null);
  const emptyVao = gl.createVertexArray();

  const U = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
  const irU = U(irProg, ['ir', 'lut', 'start', 'span']);
  const rayU = U(rayProg, ['size', 'blend', 'now', 'gap', 'tail', 'halfWidth', 'line', 'top', 'depthPx', 'images']);

  let width = 0, height = 0, dpr = 1, nVerts = 0, nImages = 1, tracedAt = null;

  // Water column on screen [px]: the surface sits just below the navbar,
  // which overlaps the cover, so that surface reflections stay visible.
  function water() {
    const nav = document.querySelector('.td-navbar');
    const top = Math.max(MARGIN * height, ((nav ? nav.offsetHeight : 0) + 12) * dpr);
    return [top, height - MARGIN * height - top];
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.round(cover.clientWidth * dpr), h = Math.round(cover.clientHeight * dpr);
    if (w === width && h === height) return;
    width = canvas.width = w;
    height = canvas.height = h;
    tracedAt = null;
  }

  function draw(t) {
    resize();
    gl.viewport(0, 0, width, height);

    // impulse response, time 0 at the top, scrolling up in real time
    gl.disable(gl.BLEND);
    gl.useProgram(irProg);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, irTex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.uniform1i(irU.ir, 0);
    gl.uniform1i(irU.lut, 1);
    gl.uniform1f(irU.start, ((t * IR_ROWS_PER_S) / IR_ROWS) % 2);
    gl.uniform1f(irU.span, (WINDOW_S * IR_ROWS_PER_S) / IR_ROWS);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // rays
    const tk = Math.floor(t / RETRACE_S) * RETRACE_S;
    const hw = 4 * dpr; // ribbon half width [px]
    if (tk !== tracedAt) {
      // keep the ray spacing on screen close to the landscape layout
      const rmax = RANGE * Math.min(1, width / height / 1.6);
      const verts = buildRays(raySet(tk, rmax), raySet(tk + RETRACE_S, rmax), width, height, hw, rmax);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbuf);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
      nVerts = verts.length / FLOATS;
      tracedAt = tk;
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(rayProg);
    gl.uniform2f(rayU.size, width, height);
    gl.uniform1f(rayU.blend, (t - tk) / RETRACE_S);
    gl.uniform1f(rayU.now, t * SPEEDUP);
    gl.uniform1f(rayU.gap, GAP);
    gl.uniform1f(rayU.tail, TAIL);
    gl.uniform1f(rayU.halfWidth, hw);
    gl.uniform1f(rayU.line, 1.2 * dpr);
    const [top, depthPx] = water();
    gl.uniform1f(rayU.top, top);
    gl.uniform1f(rayU.depthPx, depthPx);
    gl.uniform1i(rayU.images, nImages);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, nVerts, 2 * (2 * nImages + 1));
    gl.bindVertexArray(null);
  }

  // ---------------------------------------------------------------- loop
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  let visible = true, running = false, last = 0, clock = 0, prev = null;

  function frame(ms) {
    running = false;
    if (!visible || document.hidden || still.matches) { prev = null; return; }
    if (prev !== null) clock += Math.min(ms - prev, 100) / 1000; // no jump after a pause
    prev = ms;
    if (ms - last >= FRAME_MS - 2) { last = ms; draw(clock); }
    running = true;
    requestAnimationFrame(frame);
  }

  function start() {
    if (!irReady) return;
    if (!canvas.isConnected) {
      cover.prepend(canvas);
      if (still.matches) draw(8);
      requestAnimationFrame(() => canvas.classList.add('cover-live--on'));
    }
    if (still.matches) { draw(8); return; }
    if (!running) { running = true; requestAnimationFrame(frame); }
  }

  new IntersectionObserver((e) => { visible = e[0].isIntersecting; start(); }).observe(cover);
  document.addEventListener('visibilitychange', start);
  still.addEventListener('change', start);
  window.addEventListener('resize', () => { if (still.matches && irReady) draw(8); });
})();
