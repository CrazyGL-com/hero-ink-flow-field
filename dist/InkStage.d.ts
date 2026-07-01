import * as React from 'react';
interface StageProps {
    rootRef: React.RefObject<HTMLElement | null>;
    size: {
        width: number;
        height: number;
        dpr: number;
    };
    particleCount: number;
    flowScale: number;
    flowSpeed: number;
    lineWidth: number;
    lineDarkness: number;
    trailFade: number;
    inkColor: string;
    backgroundColor: string;
    pointerSwirl: number;
    transparent: boolean;
    pointerX: number;
    pointerY: number;
    pointerActive: boolean;
    isStatic: boolean;
    reducedMotion: boolean;
    seed: number;
}
export default function InkStage(props: StageProps): import("react/jsx-runtime").JSX.Element;
export {};
