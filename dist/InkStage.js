import { jsx as _jsx } from "react/jsx-runtime";
import * as React from 'react';
import { useHeroAnimationFrame } from '@crazygl/core';
// Hard cap so a max slider + a high-DPR canvas can't stall the main thread.
const MAX_PARTICLES = 8000;
// Reference pixel size: flowScale=1 yields roughly one full noise period across
// ~1300px, which produces the long, sweeping arcs the reference shows (a smaller
// value packs in many small vortices and collapses into a dense LIC texture).
const NOISE_BASE_PX = 1300;
// Per-stroke alpha is intentionally tiny: at equilibrium a pixel's darkness is
// ~ (hit-rate * alpha / trailFade), so a small alpha lets streamline pixels go
// dark while the white space between them never accumulates. lineDarkness scales
// this. The layered ink look is the sum of many faint passes, not bold lines.
const INK_ALPHA_SCALE = 0.21;
// Number of headless steps to bake a finished pattern for the static thumbnail.
const STATIC_STEPS = 520;
// ── Value noise ─────────────────────────────────────────────────────────────
// Multi-step non-linear integer hash → [0,1). NOT fract(sin(x*BIG)).
// Two 32-bit ints fold via integer mixing (Wang-hash style), then map to float.
function hash2i(ix, iy, seed) {
    let h = (ix | 0) * 374761393 + (iy | 0) * 668265263 + (seed | 0) * 2147483647;
    h = (h ^ (h >>> 13)) >>> 0;
    h = (h * 1274126177) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967296; // [0,1)
}
// Quintic smootherstep — C2 continuous, so the noise (and its gradient, our
// curl) is smooth and the trails read as smooth curves, not faceted.
function fade5(t) {
    return t * t * t * (t * (t * 6 - 15) + 10);
}
// 2D value noise in [0,1]. Bilinear-interpolated lattice of hashed values with
// quintic fade. Time is folded in as a third lattice axis (cheap) so the field
// evolves smoothly rather than snapping.
function valueNoise(x, y, z, seed) {
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    const fx = fade5(x - x0), fy = fade5(y - y0), fz = fade5(z - z0);
    const x1 = x0 + 1, y1 = y0 + 1, z1 = z0 + 1;
    // 8 lattice corners (two z-slices), bilerp each slice then lerp in z.
    const c000 = hash2i(x0 + z0 * 7919, y0, seed);
    const c100 = hash2i(x1 + z0 * 7919, y0, seed);
    const c010 = hash2i(x0 + z0 * 7919, y1, seed);
    const c110 = hash2i(x1 + z0 * 7919, y1, seed);
    const c001 = hash2i(x0 + z1 * 7919, y0, seed);
    const c101 = hash2i(x1 + z1 * 7919, y0, seed);
    const c011 = hash2i(x0 + z1 * 7919, y1, seed);
    const c111 = hash2i(x1 + z1 * 7919, y1, seed);
    const ix00 = c000 + (c100 - c000) * fx;
    const ix10 = c010 + (c110 - c010) * fx;
    const ix01 = c001 + (c101 - c001) * fx;
    const ix11 = c011 + (c111 - c011) * fx;
    const iy0 = ix00 + (ix10 - ix00) * fy;
    const iy1 = ix01 + (ix11 - ix01) * fy;
    return iy0 + (iy1 - iy0) * fz;
}
// Two-octave value noise → richer streamline detail without heavy busyness.
function fbm(x, y, z, seed) {
    return valueNoise(x, y, z, seed) * 0.65 +
        valueNoise(x * 2.03 + 11.5, y * 2.03 - 7.3, z * 1.7, seed + 101) * 0.35;
}
function parseHex(hex) {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(full, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// Cheap deterministic PRNG for particle (re)spawn — seeded, SSR-safe.
function mulberry32(a) {
    return function () {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
export default function InkStage(props) {
    const { rootRef, size, particleCount, flowScale, flowSpeed, lineWidth, lineDarkness, trailFade, inkColor, backgroundColor, pointerSwirl, transparent, pointerX, pointerY, pointerActive, isStatic, reducedMotion, seed, } = props;
    const canvasRef = React.useRef(null);
    const ctxRef = React.useRef(null);
    // Particle state — pre-allocated once at MAX, only `count` are live.
    const posXRef = React.useRef(new Float32Array(MAX_PARTICLES));
    const posYRef = React.useRef(new Float32Array(MAX_PARTICLES));
    const ageRef = React.useRef(new Float32Array(MAX_PARTICLES));
    const lifeRef = React.useRef(new Float32Array(MAX_PARTICLES));
    const seededRef = React.useRef(false);
    const rngRef = React.useRef(mulberry32(1));
    // Static buffer is baked exactly once per parameter set.
    const staticBakedRef = React.useRef(false);
    // Tracks the canvas dims the accumulation buffer was last painted at, so a
    // resize repaints the page background instead of stretching stale ink.
    const lastDimsRef = React.useRef({ w: 0, h: 0 });
    const timeRef = React.useRef(0);
    // Get the 2D context once.
    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx)
            return;
        ctxRef.current = ctx;
    }, []);
    // (Re)seed particles when the count, seed, or canvas changes meaningfully.
    const reseedParticles = React.useCallback((w, h) => {
        const count = Math.min(Math.max(1, particleCount | 0), MAX_PARTICLES);
        const rng = mulberry32((seed | 0) * 2654435761 + 12345);
        rngRef.current = rng;
        const px = posXRef.current, py = posYRef.current, ag = ageRef.current, lf = lifeRef.current;
        for (let i = 0; i < count; i++) {
            px[i] = rng() * w;
            py[i] = rng() * h;
            ag[i] = rng(); // start at varied ages so respawns desync
            lf[i] = 0.5 + rng() * 0.5; // normalized lifespan multiplier
        }
        seededRef.current = true;
    }, [particleCount, seed]);
    // Resize: size the canvas, repaint the page background, drop stale state so
    // the pattern rebuilds cleanly at the new resolution.
    React.useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = ctxRef.current;
        if (!canvas || !ctx)
            return;
        const dpr = Math.min(size?.dpr ?? 1, 2);
        const w = Math.max(1, Math.floor((size?.width ?? 1) * dpr));
        const h = Math.max(1, Math.floor((size?.height ?? 1) * dpr));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
        // Paint the page (or clear, if transparent) and reseed for the new dims.
        ctx.globalCompositeOperation = 'source-over';
        if (transparent) {
            ctx.clearRect(0, 0, w, h);
        }
        else {
            ctx.fillStyle = backgroundColor;
            ctx.fillRect(0, 0, w, h);
        }
        lastDimsRef.current = { w, h };
        reseedParticles(w, h);
        staticBakedRef.current = false;
        timeRef.current = 0;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [size?.width, size?.height, size?.dpr]);
    // When a parameter that changes the look of the buffer flips, re-prime the
    // page so we don't blend new ink over a stale palette (e.g. colour change).
    React.useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = ctxRef.current;
        if (!canvas || !ctx)
            return;
        ctx.globalCompositeOperation = 'source-over';
        if (transparent) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        else {
            ctx.fillStyle = backgroundColor;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        staticBakedRef.current = false;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [backgroundColor, transparent, inkColor]);
    // ── One simulation + draw step ──────────────────────────────────────────
    // Pulled out so the static path can run it headlessly N times to bake a
    // finished frame, and the live path can call it once per rAF tick.
    const stepAndDraw = React.useCallback((dt, applyPointer) => {
        const ctx = ctxRef.current;
        const canvas = canvasRef.current;
        if (!ctx || !canvas)
            return;
        const w = canvas.width, h = canvas.height;
        if (w < 2 || h < 2)
            return;
        const count = Math.min(Math.max(1, particleCount | 0), MAX_PARTICLES);
        const px = posXRef.current, py = posYRef.current, ag = ageRef.current, lf = lifeRef.current;
        const rng = rngRef.current;
        // ── Fade the accumulation buffer toward the page ────────────────────
        // A translucent page-coloured rect nudges old ink back to paper.
        ctx.globalCompositeOperation = 'source-over';
        if (transparent) {
            // Fade alpha down so trails fall back to fully transparent.
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = `rgba(0,0,0,${trailFade})`;
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = 'source-over';
        }
        else {
            const [br, bg, bb] = parseHex(backgroundColor);
            ctx.fillStyle = `rgba(${br},${bg},${bb},${trailFade})`;
            ctx.fillRect(0, 0, w, h);
        }
        // ── Advance the field clock ─────────────────────────────────────────
        timeRef.current += dt * flowSpeed * 0.25;
        const tz = timeRef.current;
        // ── Field constants ─────────────────────────────────────────────────
        const minDim = Math.min(w, h);
        const dpr = Math.min(size?.dpr ?? 1, 2);
        const nScale = (flowScale * dpr) / NOISE_BASE_PX; // pixel→noise frequency
        const eps = 2.0 * dpr; // central-diff step (px)
        // Advection speed: scaled so a stroke moves a few px/frame at speed 1.
        // Faster ⇒ each particle sweeps a longer arc before respawning, which
        // reads as one long continuous curve rather than many short hairs.
        const speed = 8.0 * dpr * Math.max(flowSpeed, 0.0001);
        // Pointer in pixel space (0..1 top-left → pixels; canvas is Y-down too).
        const ptrPxX = pointerX * w;
        const ptrPxY = pointerY * h;
        const swirlR = 0.32 * minDim; // soft swirl radius
        const swirlStrength = pointerSwirl * 7.0 * dpr;
        // ── Stroke style (one batched stroke for all segments) ──────────────
        // Map lineDarkness to a deliberately FAINT real alpha — the look is the
        // sum of many low-opacity passes, never one bold line. Crisp butt caps +
        // a near-hairline width keep individual strands legible (round caps blob
        // short segments into a smeared brush texture).
        const [ir, ig, ib] = parseHex(inkColor);
        const inkAlpha = Math.max(0.010, lineDarkness * INK_ALPHA_SCALE);
        ctx.strokeStyle = `rgba(${ir},${ig},${ib},${inkAlpha})`;
        ctx.lineWidth = Math.max(0.2, lineWidth) * dpr;
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'round';
        ctx.globalCompositeOperation = 'source-over';
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
            let x = px[i], y = py[i];
            // Curl of the value-noise potential ψ via central differences:
            //   v = ( ∂ψ/∂y , -∂ψ/∂x )   ⇒ divergence-free.
            const nx = x * nScale, ny = y * nScale;
            const n_xp = fbm(nx + eps * nScale, ny, tz, seed);
            const n_xm = fbm(nx - eps * nScale, ny, tz, seed);
            const n_yp = fbm(nx, ny + eps * nScale, tz, seed);
            const n_ym = fbm(nx, ny - eps * nScale, tz, seed);
            const dpsi_dx = (n_xp - n_xm) / (2 * eps);
            const dpsi_dy = (n_yp - n_ym) / (2 * eps);
            // Pure curl of the potential ⇒ strictly divergence-free: particles
            // never converge into sinks, so the field can't clump into a blob.
            // The crossing "spirograph" web instead comes from short particle
            // lives (below): each strand traces an OPEN arc, then respawns
            // elsewhere, so arcs cross at many angles rather than closing into
            // solid concentric rings.
            let vx = dpsi_dy;
            let vy = -dpsi_dx;
            const vlen = Math.hypot(vx, vy) + 1e-9;
            vx /= vlen;
            vy /= vlen;
            // ── Pointer swirl: tangential vortex within swirlR of the cursor ─
            if (applyPointer && swirlStrength > 0.0001) {
                const dx = x - ptrPxX, dy = y - ptrPxY;
                const d = Math.hypot(dx, dy) + 1e-6;
                if (d < swirlR) {
                    const falloff = 1 - d / swirlR;
                    const f = falloff * falloff * swirlStrength;
                    // tangential (perp) direction, normalized
                    const tx = -dy / d, ty = dx / d;
                    vx += tx * f / speed;
                    vy += ty * f / speed;
                    const rl = Math.hypot(vx, vy) + 1e-9;
                    vx /= rl;
                    vy /= rl;
                }
            }
            const nxp = x + vx * speed * dt * 60;
            const nyp = y + vy * speed * dt * 60;
            // Trail segment p_old → p_new.
            ctx.moveTo(x, y);
            ctx.lineTo(nxp, nyp);
            x = nxp;
            y = nyp;
            // Age + respawn. A medium lifespan (~2.5–5s) lets each particle trace a
            // long OPEN arc — long enough to read as a sweeping curve, short enough
            // that it respawns before closing a full loop into a solid ring. Fresh
            // respawns scattered across the frame keep arcs crossing at many angles.
            ag[i] += dt * (0.20 + lf[i] * 0.20);
            const out = x < -8 || x > w + 8 || y < -8 || y > h + 8;
            if (ag[i] > 1 || out) {
                x = rng() * w;
                y = rng() * h;
                ag[i] = 0;
                lf[i] = 0.5 + rng() * 0.5;
            }
            px[i] = x;
            py[i] = y;
        }
        ctx.stroke();
    }, [
        particleCount, flowScale, flowSpeed, lineWidth, lineDarkness, trailFade,
        inkColor, backgroundColor, pointerSwirl, transparent, pointerX, pointerY,
        seed, size?.dpr,
    ]);
    const effSpeed = reducedMotion ? 0 : 1;
    // ── Static / reduced-motion: bake a finished frame, then stop ───────────
    // We can't bake inside an effect reliably before the canvas has its size, so
    // the bake also runs lazily on the first animation tick when isStatic.
    const bakeStatic = React.useCallback(() => {
        if (staticBakedRef.current)
            return;
        const ctx = ctxRef.current;
        const canvas = canvasRef.current;
        if (!ctx || !canvas || canvas.width < 2)
            return;
        // Fresh page first so re-bakes don't pile up.
        ctx.globalCompositeOperation = 'source-over';
        if (transparent)
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        else {
            ctx.fillStyle = backgroundColor;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        reseedParticles(canvas.width, canvas.height);
        timeRef.current = 0;
        // Run with a steady dt; centre the swirl so a thumbnail still shows the
        // pointer's signature bend even with no live cursor.
        for (let s = 0; s < STATIC_STEPS; s++) {
            stepAndDraw(1 / 60, true);
        }
        staticBakedRef.current = true;
    }, [reseedParticles, stepAndDraw, transparent, backgroundColor]);
    useHeroAnimationFrame(rootRef, ({ delta }) => {
        if (!seededRef.current) {
            const canvas = canvasRef.current;
            if (canvas && canvas.width > 1)
                reseedParticles(canvas.width, canvas.height);
        }
        if (isStatic) {
            bakeStatic();
            return; // frozen finished pattern; no per-frame work after the bake
        }
        staticBakedRef.current = false;
        const dt = Math.min(delta, 0.05) * effSpeed;
        if (dt <= 0)
            return;
        stepAndDraw(dt, pointerActive);
    });
    return (_jsx("canvas", { ref: canvasRef, className: "crazygl-ink-flow-canvas", "aria-hidden": "true" }));
}
