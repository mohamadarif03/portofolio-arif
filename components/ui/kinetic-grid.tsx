"use client";

import { useEffect, useRef, useCallback, ReactNode } from "react";
import { cn } from "@/lib/utils";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Point {
  x: number;
  y: number;
}

interface Ripple {
  x: number;
  y: number;
  radius: number;
  opacity: number;
  born: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const CELL_SIZE = 55; // Desktop-ish size. Will dictate cols/rows
const INFLUENCE_RADIUS = 260;
const MAX_WARP = 24;
const DOT_SPACING = 28;
const LERP_SPEED = 0.08;

const LINE_BASE = { r: 255, g: 255, b: 255, a: 0.13 };
const NODE_BASE_RADIUS = 1.8;
const NODE_ACTIVE_RADIUS = 3.2;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function lerpN(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function lerpColor(
  base: { r: number; g: number; b: number; a: number },
  active: { r: number; g: number; b: number; a: number },
  t: number,
): string {
  const r = Math.round(lerpN(base.r, active.r, t));
  const g = Math.round(lerpN(base.g, active.g, t));
  const b = Math.round(lerpN(base.b, active.b, t));
  const a = lerpN(base.a, active.a, t);
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function KineticGrid({
  children,
  className,
  globalColor = "default",
}: {
  children?: ReactNode;
  className?: string;
  globalColor?: "default" | "monochrome";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bgCacheRef = useRef<HTMLCanvasElement | null>(null);
  const bgCacheMetaRef = useRef<{ w: number; h: number; isLight: boolean } | null>(null);

  const mouseRef = useRef<Point>({ x: -9999, y: -9999 });
  const targetMouseRef = useRef<Point>({ x: -9999, y: -9999 });
  const ripplesRef = useRef<Ripple[]>([]);
  const rafRef = useRef<number>(0);
  const sizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const rectRef = useRef<DOMRect | null>(null);
  const isVisibleRef = useRef(true);
  const reducedMotionRef = useRef(false);

  const isLightRef = useRef(false);

  useEffect(() => {
    const updateTheme = () => {
      const isLight = 
        document.documentElement.getAttribute("data-theme") === "light" ||
        document.documentElement.classList.contains("light");
      isLightRef.current = isLight;
    };

    updateTheme();

    const observer = new MutationObserver(() => {
      updateTheme();
    });

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });

    return () => observer.disconnect();
  }, []);

  // ── Warp ────────────────────────────────────────────────────────────────────

  const getWarpedPoint = useCallback(
    (
      gx: number,
      gy: number,
      col: number,
      row: number,
      mouse: Point,
      ripples: Ripple[],
      cols: number,
      rows: number,
    ): { pt: Point; proximity: number } => {
      // Edge pin - smoothly locks boundary rows/cols in place
      const edgeMargin = 1.5;
      const colPin = Math.min(
        col / edgeMargin,
        (cols - 1 - col) / edgeMargin,
        1,
      );
      const rowPin = Math.min(
        row / edgeMargin,
        (rows - 1 - row) / edgeMargin,
        1,
      );
      const pinFactor = colPin * colPin * rowPin * rowPin;

      const dx = gx - mouse.x;
      const dy = gy - mouse.y;
      const dist = Math.sqrt(dx * dx + dy * dy);

      const proximity = Math.max(0, 1 - dist / INFLUENCE_RADIUS) * pinFactor;

      // Ripple displacement
      let rx = 0,
        ry = 0;
      for (const r of ripples) {
        const rdx = gx - r.x;
        const rdy = gy - r.y;
        const rdist = Math.sqrt(rdx * rdx + rdy * rdy);
        const waveWidth = 55;
        const diff = rdist - r.radius;
        if (Math.abs(diff) < waveWidth) {
          const strength =
            (1 - Math.abs(diff) / waveWidth) * r.opacity * 18 * pinFactor;
          const angle = Math.atan2(rdy, rdx);
          const sign = diff < 0 ? -1 : 1;
          rx += Math.cos(angle) * strength * sign * -1;
          ry += Math.sin(angle) * strength * sign * -1;
        }
      }

      // Cursor warp with bell falloff
      if (dist < INFLUENCE_RADIUS && dist > 0 && pinFactor > 0) {
        const t = dist / INFLUENCE_RADIUS;
        const eased = t < 0.01 ? 0 : (1 - t) * (1 - t) * Math.min(1, dist / 60);
        const warpAmt = eased * MAX_WARP * pinFactor;
        const angle = Math.atan2(dy, dx);
        return {
          pt: {
            x: gx - Math.cos(angle) * warpAmt + rx,
            y: gy - Math.sin(angle) * warpAmt + ry,
          },
          proximity,
        };
      }

      return { pt: { x: gx + rx, y: gy + ry }, proximity };
    },
    [],
  );

  // ── Draw ────────────────────────────────────────────────────────────────────

  const draw = useCallback(
    (now: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const { w: W, h: H } = sizeRef.current;
      const mouse = mouseRef.current;
      const ripples = ripplesRef.current;

      const isLight = isLightRef.current;

      const theme = isLight
        ? {
            bg: "#FAFAFA",
            lineBase: { r: 17, g: 19, b: 24, a: 0.07 },
            lineActive: { r: 37, g: 99, b: 235, a: 0.85 }, // #2563EB accent
            nodeBase: { r: 17, g: 19, b: 24, a: 0.18 },
            nodeActive: { r: 37, g: 99, b: 235, a: 1.0 },
            dots: "rgba(17,19,24,0.04)",
            glow: "37,99,235",
            ripple: "37,99,235",
          }
        : {
            bg: "#0B0F14",
            lineBase: { r: 255, g: 255, b: 255, a: 0.12 },
            lineActive: { r: 37, g: 99, b: 235, a: 0.9 }, // #2563EB accent
            nodeBase: { r: 255, g: 255, b: 255, a: 0.2 },
            nodeActive: { r: 37, g: 99, b: 235, a: 1.0 },
            dots: "rgba(255,255,255,0.06)",
            glow: "37,99,235",
            ripple: "59,130,246",
          };

      ctx.clearRect(0, 0, W, H);

      // Cached static background + dot matrix (rebuilt only on size or theme change)
      const cacheMeta = bgCacheMetaRef.current;
      if (
        !bgCacheRef.current ||
        !cacheMeta ||
        cacheMeta.w !== W ||
        cacheMeta.h !== H ||
        cacheMeta.isLight !== isLight
      ) {
        const offscreen = bgCacheRef.current ?? document.createElement("canvas");
        offscreen.width = W;
        offscreen.height = H;
        const octx = offscreen.getContext("2d");
        if (octx) {
          octx.fillStyle = theme.bg;
          octx.fillRect(0, 0, W, H);
          octx.fillStyle = theme.dots;
          octx.beginPath();
          for (let x = DOT_SPACING / 2; x < W; x += DOT_SPACING) {
            for (let y = DOT_SPACING / 2; y < H; y += DOT_SPACING) {
              octx.moveTo(x + 0.7, y);
              octx.arc(x, y, 0.7, 0, Math.PI * 2);
            }
          }
          octx.fill();
        }
        bgCacheRef.current = offscreen;
        bgCacheMetaRef.current = { w: W, h: H, isLight };
      }

      if (bgCacheRef.current) {
        ctx.drawImage(bgCacheRef.current, 0, 0);
      }

      // Update ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        const age = (now - r.born) / 1000;
        // FIX: Ensure radius is never negative
        r.radius = Math.max(0, age * 400);
        r.opacity = Math.max(0, 1 - age * 1.2);
        if (r.opacity <= 0) ripples.splice(i, 1);
      }

      // ── Build warped grid ─────────────────────────────────────────────────
      const cols = Math.max(2, Math.ceil(W / CELL_SIZE)) + 1;
      const rows = Math.max(2, Math.ceil(H / CELL_SIZE)) + 1;
      const cellW = W / (cols - 1);
      const cellH = H / (rows - 1);

      const pts: Point[][] = [];
      const prox: number[][] = [];

      for (let row = 0; row < rows; row++) {
        pts[row] = [];
        prox[row] = [];
        for (let col = 0; col < cols; col++) {
          const { pt, proximity } = getWarpedPoint(
            col * cellW,
            row * cellH,
            col,
            row,
            mouse,
            ripples,
            cols,
            rows,
          );
          pts[row][col] = pt;
          prox[row][col] = proximity;
        }
      }

      // ── Grid lines (batch inactive lines into 1 stroke call) ──────────────
      ctx.lineCap = "butt";
      ctx.beginPath();
      const activeSegments: Array<{ p1: Point; p2: Point; t: number }> = [];

      const queueSegment = (p1: Point, p2: Point, pr1: number, pr2: number) => {
        const avg = (pr1 + pr2) / 2;
        if (avg <= 0.005) {
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
        } else {
          const t = avg * avg * (3 - 2 * avg); // smoothstep
          activeSegments.push({ p1, p2, t });
        }
      };

      for (let row = 0; row < rows; row++)
        for (let col = 0; col < cols - 1; col++)
          queueSegment(
            pts[row][col],
            pts[row][col + 1],
            prox[row][col],
            prox[row][col + 1],
          );

      for (let col = 0; col < cols; col++)
        for (let row = 0; row < rows - 1; row++)
          queueSegment(
            pts[row][col],
            pts[row + 1][col],
            prox[row][col],
            prox[row + 1][col],
          );

      ctx.strokeStyle = `rgba(${theme.lineBase.r},${theme.lineBase.g},${theme.lineBase.b},${theme.lineBase.a})`;
      ctx.lineWidth = 0.8;
      ctx.stroke();

      for (const seg of activeSegments) {
        ctx.beginPath();
        ctx.moveTo(seg.p1.x, seg.p1.y);
        ctx.lineTo(seg.p2.x, seg.p2.y);
        ctx.strokeStyle = lerpColor(theme.lineBase, theme.lineActive, seg.t);
        ctx.lineWidth = lerpN(0.8, 1.5, seg.t);
        ctx.stroke();
      }

      // ── Intersection nodes (batch inactive nodes into 1 fill call) ────────
      ctx.beginPath();
      const activeNodes: Array<{ p: Point; t: number; r: number }> = [];

      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const p = pts[row][col];
          const pr = prox[row][col];
          if (pr <= 0.005) {
            ctx.moveTo(p.x + NODE_BASE_RADIUS, p.y);
            ctx.arc(p.x, p.y, NODE_BASE_RADIUS, 0, Math.PI * 2);
          } else {
            const t = pr * pr * (3 - 2 * pr); // smoothstep
            const r = lerpN(NODE_BASE_RADIUS, NODE_ACTIVE_RADIUS, t);
            activeNodes.push({ p, t, r });
          }
        }
      }

      ctx.fillStyle = `rgba(${theme.nodeBase.r},${theme.nodeBase.g},${theme.nodeBase.b},${theme.nodeBase.a})`;
      ctx.fill();

      for (const { p, t, r } of activeNodes) {
        // Outer glow ring for active nodes
        if (t > 0.3) {
          const glowR = r + lerpN(0, 6, (t - 0.3) / 0.7);
          const grd = ctx.createRadialGradient(
            p.x,
            p.y,
            r * 0.5,
            p.x,
            p.y,
            glowR,
          );
          grd.addColorStop(0, `rgba(${theme.glow},${(t * 0.3).toFixed(3)})`);
          grd.addColorStop(1, `rgba(${theme.glow},0)`);
          ctx.beginPath();
          ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
          ctx.fillStyle = grd;
          ctx.fill();
        }

        // Node fill
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = lerpColor(theme.nodeBase, theme.nodeActive, t);
        ctx.fill();
      }

      // ── Ripple rings ──────────────────────────────────────────────────────
      for (const r of ripples) {
        // FIX: Ensure radius is positive before drawing arc
        const safeRadius = Math.max(0, r.radius);
        ctx.beginPath();
        ctx.arc(r.x, r.y, safeRadius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${theme.ripple},${(r.opacity * 0.28).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    },
    [getWarpedPoint, globalColor],
  );

  // ── Animation loop (auto-pauses when idle, offscreen, or hidden) ─────────

  const animate = useCallback(
    (now: number) => {
      rafRef.current = 0;
      if (!isVisibleRef.current || document.hidden) return;

      const m = mouseRef.current;
      const t = targetMouseRef.current;

      m.x = lerpN(m.x, t.x, LERP_SPEED);
      m.y = lerpN(m.y, t.y, LERP_SPEED);

      const settled =
        Math.abs(m.x - t.x) < 0.05 &&
        Math.abs(m.y - t.y) < 0.05 &&
        ripplesRef.current.length === 0;

      if (settled) {
        m.x = t.x;
        m.y = t.y;
      }

      draw(now);

      if (!settled && !reducedMotionRef.current) {
        rafRef.current = requestAnimationFrame(animate);
      }
    },
    [draw],
  );

  const scheduleFrame = useCallback(() => {
    if (!rafRef.current && isVisibleRef.current && !document.hidden) {
      rafRef.current = requestAnimationFrame(animate);
    }
  }, [animate]);

  // Trigger a redraw when theme changes
  useEffect(() => {
    const observer = new MutationObserver(() => {
      scheduleFrame();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => observer.disconnect();
  }, [scheduleFrame]);

  // ── Setup ───────────────────────────────────────────────────────────────────

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    reducedMotionRef.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const updateRect = () => {
      rectRef.current = canvas.getBoundingClientRect();
    };

    const setSize = () => {
      const rect = canvas.getBoundingClientRect();
      rectRef.current = rect;
      const w = rect.width || window.innerWidth;
      const h = rect.height || window.innerHeight;
      canvas.width = w;
      canvas.height = h;
      sizeRef.current = { w, h };
      if (mouseRef.current.x === -9999) {
        mouseRef.current = { x: -9999, y: -9999 };
        targetMouseRef.current = { x: -9999, y: -9999 };
      }
      draw(performance.now());
    };

    setSize();
    window.addEventListener("resize", setSize, { passive: true });
    window.addEventListener("scroll", updateRect, { passive: true });

    const intersectionObserver = new IntersectionObserver(
      ([entry]) => {
        isVisibleRef.current = entry.isIntersecting;
        if (entry.isIntersecting) {
          updateRect();
          scheduleFrame();
        } else if (rafRef.current) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = 0;
        }
      },
      { threshold: 0 },
    );
    intersectionObserver.observe(container);

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafRef.current) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = 0;
        }
      } else {
        scheduleFrame();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    const onMouseMove = (e: MouseEvent) => {
      if (!isVisibleRef.current || reducedMotionRef.current) return;
      const rect = rectRef.current ?? canvas.getBoundingClientRect();
      rectRef.current = rect;
      targetMouseRef.current = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
      scheduleFrame();
    };

    const onClick = (e: MouseEvent) => {
      if (!isVisibleRef.current || reducedMotionRef.current) return;
      const rect = rectRef.current ?? canvas.getBoundingClientRect();
      rectRef.current = rect;
      ripplesRef.current.push({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        radius: 0,
        opacity: 1,
        born: performance.now(),
      });
      scheduleFrame();
    };

    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("click", onClick, { passive: true });

    return () => {
      window.removeEventListener("resize", setSize);
      window.removeEventListener("scroll", updateRect);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("click", onClick);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      intersectionObserver.disconnect();
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [animate, draw, scheduleFrame]);

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative w-full overflow-hidden",
        className,
      )}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full z-0 pointer-events-none"
      />

      <div className="relative z-10 w-full h-full">{children}</div>
    </div>
  );
}
