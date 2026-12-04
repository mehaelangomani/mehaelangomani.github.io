import * as THREE from 'three';

export interface RibbonDomRefs {
  track: HTMLElement;
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  l1: HTMLElement;
  l2: HTMLElement;
  cap: HTMLElement;
  hint: HTMLElement;
  glow: HTMLElement;
  name: HTMLElement;
}

interface GridRect {
  x: number;
  y: number;
  w: number;
  h: number;
  vw: number;
  vh: number;
  c: number;
  r: number;
}

interface RibbonCard {
  i: number;
  title: string;
  url: string;
  tex: THREE.Texture | null;
  geo: THREE.PlaneGeometry;
  mat: THREE.ShaderMaterial;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  rect: GridRect | null;
  failed: boolean;
  onLoadedData: (t: THREE.Texture) => void;
  onError: () => void;
  hoverScale: number;
  hoverY: number;
  hoverBright: number;
}



export const WORK: ReadonlyArray<readonly [string, string]> = [
  ['Image 1', '/images/image1.png'],
  ['Image 2', '/images/image2.png'],
  ['Image 3', '/images/image3.png'],
  ['Image 4', '/images/image8.png'],
  ['Image 5', '/images/image5.png'],
  ['Image 6', '/images/image6.png'],
  ['Image 7', '/images/image7.png'],
  ['Image 8', '/images/image8.png'],
];

const clamp = (x: number, a = 0, b = 1): number => Math.min(b, Math.max(a, x));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (t: number): number => t * t * (3 - 2 * t);
const out = (t: number): number => 1 - (1 - t) ** 3;
const span = (p: number, a: number, b: number): number => clamp((p - a) / (b - a));

const FOV = 35;
const SAMPLES = 1200;
const PH0 = -1.5;
const PH1 = Math.PI * 2 + 1.35;

const CARD_W = 2.1;
const CARD_H = 1.32;
const GAP = 0.03;
const STEP = CARD_W + GAP;
const NX = 28;
const NY = 3;
const GZ = 8;
const RIB_A = 0.14;
const RIB_B = 0.63;

const vs = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
const fs = `uniform sampler2D map;uniform vec2 cover;uniform float aspect,ready,radius,hover;varying vec2 vUv;
void main(){
  vec2 q=(abs(vUv-.5)-.5)*vec2(aspect,1.)+radius;
  float d=length(max(q,0.))+min(max(q.x,q.y),0.)-radius;
  float px=fwidth(d),a=1.-smoothstep(-px,px,d);
  if(a<.01)discard;
  vec2 uv=vUv;if(!gl_FrontFacing)uv.x=1.-uv.x;
  vec3 c=mix(vec3(.075),texture2D(map,(uv-.5)*cover+.5).rgb,ready);
  c=c*(1.0+hover*0.12);
  float edge=smoothstep(-.012-px,-.012,d);
  gl_FragColor=vec4(mix(c,vec3(1.),edge*.1),a);
}`;

function detectSoftwareWebGL(): boolean {
  const probeCanvas = document.createElement('canvas');
  const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param) ?? '');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

// Reusable math vectors outside the frame loop to prevent per-frame GC
const _op = new THREE.Vector3();
const _ot = new THREE.Vector3();
const _up = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);
const _vp = new THREE.Vector3();

export function initVanteRibbonScene(refs: RibbonDomRefs): () => void {
  const isSoftwareGl = detectSoftwareWebGL();
  const renderer = new THREE.WebGLRenderer({
    canvas: refs.canvas,
    antialias: !isSoftwareGl,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);

  /* ---------- ribbon path ---------- */
  let pathLength = 1;
  const pathP: THREE.Vector3[] = [];
  const pathT: THREE.Vector3[] = [];

  function buildPath(): void {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 160; i++) {
      const t = i / 160;
      const ph = mix(PH0, PH1, t);
      const cs = Math.cos(ph);
      const u = 2 * t - 1;
      // a shallow arc close to the camera, then long runs far behind it
      const depth = cs > 0 ? 7.6 + 16.4 * cs ** 0.9 : 7.6 + 2.2 * cs;
      const edge = 0.84 + 0.5 * span(0.14 - t, 0, 0.14) + 0.8 * span(t, 0.84, 1);
      pts.push(
        new THREE.Vector3(
          edge * Math.sin(ph) * depth * 0.561,
          0.5 * Math.sign(u) * Math.abs(u) ** 1.4 * depth * 0.63,
          -depth,
        ),
      );
    }
    const path = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    path.arcLengthDivisions = 1500;
    pathLength = path.getLength();
    pathP.length = 0;
    pathT.length = 0;
    for (let i = 0; i <= SAMPLES; i++) {
      const u = i / SAMPLES;
      pathP.push(path.getPointAt(u));
      pathT.push(path.getTangentAt(u));
    }
  }

  function at(s: number, op: THREE.Vector3, ot: THREE.Vector3): void {
    const f = clamp(s / pathLength) * SAMPLES;
    const i = Math.min(SAMPLES - 1, Math.floor(f));
    const k = f - i;
    op.lerpVectors(pathP[i], pathP[i + 1], k);
    ot.lerpVectors(pathT[i], pathT[i + 1], k).normalize();
  }

  /* ---------- cards ---------- */
  const loader = new THREE.TextureLoader();
  const cards: RibbonCard[] = WORK.map(([title, src], i) => {
    const url = src;

    const geo = new THREE.PlaneGeometry(1, 1, NX, NY);
    const mat = new THREE.ShaderMaterial({
      vertexShader: vs,
      fragmentShader: fs,
      transparent: true,
      side: THREE.DoubleSide,
      uniforms: {
        map: { value: null },
        cover: { value: new THREE.Vector2(1, 1) },
        aspect: { value: CARD_W / CARD_H },
        ready: { value: 0 },
        hover: { value: 0 },
        radius: { value: 0.018 },
      },
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);

    let tex: THREE.Texture | null = null;
    const card: RibbonCard = {
      i,
      title,
      url,
      tex: null,
      geo,
      mat,
      mesh,
      rect: null,
      failed: false,
      hoverScale: 1,
      hoverY: 0,
      hoverBright: 0,
      onLoadedData: (t: THREE.Texture) => {
        tex = t;
        t.colorSpace = THREE.NoColorSpace;
        t.minFilter = THREE.LinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.generateMipmaps = false;
        mat.uniforms.map.value = t;
        console.log('[ribbon] loaded', title, t.image?.naturalWidth, t.image?.naturalHeight);
        if (t.image?.naturalWidth > 0 && t.image?.naturalHeight > 0) {
          const va = t.image.naturalWidth / t.image.naturalHeight;
          const ca = CARD_W / CARD_H;
          mat.uniforms.cover.value.set(va > ca ? ca / va : 1, va > ca ? 1 : va / ca);
          mat.uniforms.ready.value = 1;
          card.failed = false;
        }
      },
      onError: () => {
        card.failed = true;
        mat.uniforms.ready.value = 0;
        console.error(`[Vante] Image failed to load (${title}): ${url}`);
      },
    };

    loader.load(url, card.onLoadedData, undefined, card.onError);
    return card;
  });

  /* ---------- layout ---------- */
  let W = 1;
  let H = 1;
  let asp = 1;
  let cols = 3;
  let rows = 2;
  let tanH = 0.3153;

  function resize(): void {
    W = window.innerWidth;
    H = window.innerHeight;
    asp = W / Math.max(1, H);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W, H, false);
    camera.aspect = asp;
    camera.fov = asp < 16 / 9 ? (Math.atan(0.561 / asp) * 360) / Math.PI : FOV;
    camera.updateProjectionMatrix();
    tanH = Math.tan((camera.fov * Math.PI) / 360);
    cols = asp < 0.9 ? 2 : 3;
    rows = asp < 0.9 ? 3 : 2;
  }

  window.addEventListener('resize', resize);
  resize();
  buildPath();

  function grid(i: number): GridRect {
    const vh = 2 * GZ * tanH;
    const vw = vh * asp;
    const gw = vw * (cols === 3 ? 0.74 : 0.88);
    const gap = gw * 0.017;
    const cw = (gw - gap * (cols - 1)) / cols;
    const ch = cw / (CARD_W / CARD_H);
    const gh = ch * rows + gap * 1.6 * (rows - 1);
    const c = i % cols;
    const r = Math.floor(i / cols);
    return {
      x: -gw / 2 + cw / 2 + c * (cw + gap),
      y: gh / 2 - ch / 2 - r * (ch + gap * 1.6),
      w: cw,
      h: ch,
      vw,
      vh,
      c,
      r,
    };
  }

  /* ---------- scroll ---------- */
  let target = 0;
  let p = 0;
  let hoveredIndex = -1;
  let focusedIndex = -1;

  const readScroll = (): void => {
    // Progress is local to this gallery section, not the whole document.
    // This lets the ribbon begin at 0 when the visitor reaches this section.
    const rect = refs.track.getBoundingClientRect();
    const maxScroll = Math.max(1, refs.track.offsetHeight - window.innerHeight);
    target = clamp(-rect.top / maxScroll);
  };
  window.addEventListener('scroll', readScroll, { passive: true });
  readScroll();

  /* ---------- pose ---------- */
  function poseRibbon(c: RibbonCard, head: number): void {
    const pos = c.geo.attributes.position as THREE.BufferAttribute;
    const centre = head - c.i * STEP;
    for (let iy = 0; iy <= NY; iy++) {
      for (let ix = 0; ix <= NX; ix++) {
        const k = iy * (NX + 1) + ix;
        const lu = ix / NX - 0.5;
        const lv = 0.5 - iy / NY;
        at(centre + lu * CARD_W, _op, _ot);
        // keep the sheet upright, leaning a little into the turn
        _up.copy(_Y).addScaledVector(_ot, -_Y.dot(_ot)).normalize();
        _vp.copy(_op).addScaledVector(_up, lv * CARD_H);
        pos.setXYZ(k, _vp.x, _vp.y, _vp.z);
      }
    }
    pos.needsUpdate = true;
  }

  function poseGrid(c: RibbonCard, q: number): void {
    const g = grid(c.i);
    const pos = c.geo.attributes.position as THREE.BufferAttribute;
    const dx = (g.c - (cols - 1) / 2) * 1.2;
    const dy = g.r < rows / 2 ? 1 : -1;
    const ox = dx * g.vw * 0.62 * (1 - q);
    const oy = dy * g.vh * (g.c === 1 ? 0.95 : 0.34) * (1 - q);
    const tilt = (1 - q) * 0.22 * (g.c - 1 || 0.5) * dy;
    const cs = Math.cos(tilt);
    const sn = Math.sin(tilt);
    for (let iy = 0; iy <= NY; iy++) {
      for (let ix = 0; ix <= NX; ix++) {
        const k = iy * (NX + 1) + ix;
        const x = (ix / NX - 0.5) * g.w;
        const y = (0.5 - iy / NY) * g.h;
        pos.setXYZ(
          k,
          g.x + ox + x * cs - y * sn,
          g.y + oy + x * sn + y * cs,
          -GZ - (1 - q) * 0.6 * Math.sin((ix / NX) * Math.PI),
        );
      }
    }
    pos.needsUpdate = true;
    c.rect = g;
  }

  function render(): void {
    const pp = p;
    // headline runs right across the page in opposite directions
    const rise = 1 - out(span(pp, 0, 0.12));
    const run = mix(-50, 76, span(pp, 0, 0.58));
    refs.l1.style.transform = `translate3d(${run}vw,${rise * 34}vh,0)`;
    refs.l2.style.transform = `translate3d(${-run}vw,${rise * 34}vh,0)`;

    const capA = 1 - span(pp, 0.52, 0.57);
    refs.cap.style.opacity = String(capA);
    refs.cap.style.transform = `translate(-50%,calc(-50% + ${rise * 34}vh))`;

    const intro = String(1 - span(pp, 0, 0.05));
    refs.hint.style.opacity = intro;
    refs.glow.style.opacity = intro;

    // ribbon, then the grid
    const pr = span(pp, RIB_A, RIB_B);
    const head = mix(0, pathLength + cards.length * STEP, pr);
    for (const c of cards) {
      const s = head - c.i * STEP;
      const end = pathLength - CARD_W;
      if (s < end) {
        c.mesh.visible = s > CARD_W;
        c.rect = null;
        if (c.mesh.visible) poseRibbon(c, head);
       } else if (c.i < cols * rows) {
         // each card flies to its slot the moment it leaves the rail
         const st = mix(RIB_A, RIB_B, (end + c.i * STEP) / (pathLength + cards.length * STEP));
         const q = out(span(pp, st, st + 0.13));
         c.mesh.visible = q > 0.001;
          if (c.mesh.visible) {
            poseGrid(c, q);
            const active = c.i === hoveredIndex || c.i === focusedIndex;
            const targetScale = active ? 1.03 : 1;
            const targetY = active ? -0.05 : 0;
            const targetBright = active ? 1 : 0;
            c.hoverScale += (targetScale - c.hoverScale) * 0.15;
            c.hoverY += (targetY - c.hoverY) * 0.15;
            c.hoverBright += (targetBright - c.hoverBright) * 0.15;
            c.mat.uniforms.hover.value = c.hoverBright;
            c.mesh.scale.set(c.hoverScale, c.hoverScale, 1);
            c.mesh.position.y = c.hoverY;
          }
      } else {
        c.mesh.visible = false;
        c.rect = null;
      }
    }
    renderer.render(scene, camera);
  }

  /* ---------- hover ---------- */
  const GRID_URLS: Record<number, string> = {
    0: 'https://agrova-optimizer.netlify.app/',
    1: 'https://ace-study-app-backend.vercel.app/',
    2: 'https://linksentry-ml-hudhpa6ppkjdz8wkjge6vb.streamlit.app/',
    4: 'https://saiuconnect.vercel.app/',
    5: 'https://mehaelangomani.github.io/shea-ai-interface-gallery/',
    3: 'https://github.com/mehaelangomani/HTML-CSS-JS-Code-Templates',
  };

  const onPointerMove = (e: PointerEvent): void => {
    hoveredIndex = -1;
    if (p > 0.86) {
      const nx = e.clientX / W - 0.5;
      const ny = 0.5 - e.clientY / H;
      for (const c of cards) {
        const g = c.rect;
        if (!g) continue;
        const x = nx * g.vw;
        const y = ny * g.vh;
        if (Math.abs(x - g.x) < g.w / 2 && Math.abs(y - g.y) < g.h / 2) {
          hoveredIndex = c.i;
          focusedIndex = c.i;
          break;
        }
      }
    }
    refs.name.style.opacity = '0';
  };

  const onPointerLeave = (): void => {
    hoveredIndex = -1;
    refs.name.style.opacity = '0';
  };

  const onPointerClick = (e: PointerEvent): void => {
    if (p > 0.86) {
      const nx = e.clientX / W - 0.5;
      const ny = 0.5 - e.clientY / H;
      for (const c of cards) {
        const g = c.rect;
        if (!g) continue;
        const x = nx * g.vw;
        const y = ny * g.vh;
        if (Math.abs(x - g.x) < g.w / 2 && Math.abs(y - g.y) < g.h / 2) {
          const url = GRID_URLS[c.i];
          if (url) {
            window.open(url, '_blank', 'noopener,noreferrer');
          }
          return;
        }
      }
    }
  };

  refs.stage.addEventListener('pointermove', onPointerMove);
  refs.stage.addEventListener('pointerleave', onPointerLeave);
  refs.stage.addEventListener('pointerup', onPointerClick);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (focusedIndex < 0) focusedIndex = 0;
    let row = Math.floor(focusedIndex / 3);
    let col = focusedIndex % 3;
    if (e.key === 'ArrowLeft') col = Math.max(0, col - 1);
    else if (e.key === 'ArrowRight') col = Math.min(2, col + 1);
    else if (e.key === 'ArrowUp') row = Math.max(0, row - 1);
    else if (e.key === 'ArrowDown') row = Math.min(1, row + 1);
    else return;
    e.preventDefault();
    focusedIndex = row * 3 + col;
    hoveredIndex = focusedIndex;
  };

  window.addEventListener('keydown', onKeyDown);

  if (!isSoftwareGl) {
    renderer.compile(scene, camera);
  }

  /* ---------- loop ---------- */
  let disposed = false;
  let rafId = 0;
  let lastTime = 0;

  function loop(now: number): void {
    if (disposed) return;

    const dt = lastTime > 0 ? Math.min(1000, now - lastTime) : 1000 / 60;
    lastTime = now;
    const alpha = 1 - Math.pow(1 - 0.09, dt / (1000 / 60));

    p += (target - p) * alpha;
    if (Math.abs(target - p) < 0.00005) p = target;

    render();
    rafId = requestAnimationFrame(loop);
  }

  rafId = requestAnimationFrame(loop);

  /* ---------- cleanup ---------- */
  return () => {
    disposed = true;
    cancelAnimationFrame(rafId);

    window.removeEventListener('resize', resize);
    window.removeEventListener('scroll', readScroll);
    refs.stage.removeEventListener('pointermove', onPointerMove);
    refs.stage.removeEventListener('pointerleave', onPointerLeave);
    refs.stage.removeEventListener('pointerup', onPointerClick);
    window.removeEventListener('keydown', onKeyDown);

    for (const c of cards) {
      scene.remove(c.mesh);
      c.geo.dispose();
      c.mat.dispose();
      c.tex?.dispose();
    }

    renderer.dispose();
  };
}





