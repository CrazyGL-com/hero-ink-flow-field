import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import CrazyGLWrapper, { useContent, useHeroReady, } from '@crazygl/core';
import metadata from './metadata.json';
import InkStage from './InkStage';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Ink Flow Field

   Reference: background canvas of https://nirnor.jp/ (three.js r182). Thin
   charcoal lines drift across near-white, leaving long curved trails that
   layer into delicate spirograph / flower-like ink patterns.

   Physics statement
     A curl-noise (Perlin/value flow-field) particle advection. The velocity
     field is the curl of a scalar noise potential ψ:

         ψ(p, t) = valueNoise(p * flowScale, t)
         v       = curl(ψ) = ( ∂ψ/∂y , -∂ψ/∂x )

     Taking the curl of a scalar potential gives a DIVERGENCE-FREE field
     (∇·v = ∂²ψ/∂x∂y - ∂²ψ/∂y∂x = 0), so particles never collapse into sinks
     or spray out of sources — they trace smooth, fluid streamlines. This is
     Bridson, Hourihan & Nordenstam, "Curl-Noise for Procedural Fluid Flow"
     (SIGGRAPH 2007). We approximate the partials with central differences of
     the noise field rather than an analytic gradient — cheap and smooth
     enough at hairline stroke widths.

     Per particle, per frame:
       v       = curl(noise(p, t))                  // base current
       v      += pointerSwirl term near the cursor  // tangential vortex
       p_new   = p + v * speed * dt
       stroke  : thin dark line from p_old → p_new   // the trail segment
       respawn when p leaves the field (wrap to a fresh random point).

   Trail accumulation (the "soft ink" look)
     The canvas is NEVER fully cleared. Each frame we paint a translucent
     PAGE-coloured rectangle over everything (alpha = trailFade), nudging old
     ink back toward the paper, then stroke the new segments on top. Thousands
     of faint, low-alpha passes accumulate into the layered curve build-up.
     Lower trailFade ⇒ longer-lived trails ⇒ denser spirograph.

   Pointer interaction
     A swirl (tangential rotation) is added to the field within a soft radius
     of the cursor, bending nearby streamlines into a gentle vortex.

   Reduced-motion / static
     When reducedMotion is on, the input mode is 'none', or the gallery
     thumbnail is requested, InkStage pre-runs a few hundred simulation steps
     into the accumulation buffer, then stops the rAF loop — freezing a
     finished, delicate pattern (not a blank or half-built frame).

   Anti-patterns checked off (per skill catalog):
     • value noise with a multi-step non-linear integer hash (NO fract(sin)).
     • all per-frame particle data pre-allocated in flat typed arrays; zero
       allocation inside the rAF callback.
     • DPR capped at 2; resize handled by reseeding the accumulation buffer.
   ───────────────────────────────────────────────────────────────────────── */
function InkFlowFieldHero(props) {
    const { rootRef, input, seed, reducedMotion, particleCount = 3500, flowScale = 1.0, flowSpeed = 1.0, lineWidth = 0.6, lineDarkness = 0.55, trailFade = 0.056, inkColor = '#2a2a2e', backgroundColor = '#f4f4f2', pointerSwirl = 0.8, transparent = false, } = props;
    const content = useContent(props);
    useHeroReady(props);
    const inputMode = input?.mode ?? 'pointer';
    const inputActive = !!input?.active;
    const inputX = typeof input?.x === 'number' ? input.x : 0.5;
    const inputY = typeof input?.y === 'number' ? input.y : 0.5;
    const isStatic = !!reducedMotion || inputMode === 'none';
    const stageProps = {
        particleCount,
        flowScale,
        flowSpeed,
        lineWidth,
        lineDarkness,
        trailFade,
        inkColor,
        backgroundColor,
        pointerSwirl,
        transparent: !!transparent,
        pointerX: inputX,
        pointerY: inputY,
        pointerActive: inputActive,
        isStatic,
        reducedMotion: !!reducedMotion,
        seed: typeof seed === 'number' ? seed : 1,
        rootRef,
        size: props.size,
    };
    return (_jsxs(_Fragment, { children: [_jsx("crazygl-stage", { style: { background: transparent ? 'transparent' : backgroundColor }, children: _jsx(InkStage, { ...stageProps }) }), _jsx("crazygl-content", { children: _jsx("div", { className: "crazygl-ink-flow-copy", children: content.node }) })] }));
}
export default function InkFlowField(props) {
    return _jsx(CrazyGLWrapper, { hero: InkFlowFieldHero, metadata: metadata, ...props });
}
export { metadata };
