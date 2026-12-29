import { useEffect, useRef, useState } from "react";
import {
  aimAroundJoint,
  compileLayout,
  detachPiece,
  endPoint,
  nameTaken,
  pieceEnds,
  pivotPiece,
  previewLoop,
  settle,
  snapPiece,
  type CustomLayout,
  type Piece,
  type PieceKind,
} from "@/game/custom";
import type { Pt } from "@/game/geom";
import { drawCurb, drawProp } from "@/game/render";
import type { PropKind } from "@/game/types";

const TABLE = { x: 80, y: 80, w: 2200, h: 1500 };

const TOOLS: { kind: PieceKind; label: string }[] = [
  { kind: "straight", label: "Straight" },
  { kind: "left", label: "Bend" },
  { kind: "start", label: "Starting line" },
  { kind: "jump", label: "Jump" },
  { kind: "boost", label: "Boost" },
  { kind: "block", label: "Block" },
  { kind: "mug", label: "Mug" },
  { kind: "cereal", label: "Cereal" },
  { kind: "toast", label: "Toast" },
  { kind: "pencil", label: "Pencil" },
  { kind: "book", label: "Book" },
  { kind: "plant", label: "Plant" },
  { kind: "jam", label: "Jam" },
  { kind: "butter", label: "Butter" },
];

function pieceId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function TrackEditor({
  initial,
  onClose,
  onSave,
}: {
  initial: CustomLayout | null;
  onClose: () => void;
  onSave: (layout: CustomLayout) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef({ zoom: 1, cx: TABLE.x + TABLE.w / 2, cy: TABLE.y + TABLE.h / 2 });
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinchDist = useRef<number | null>(null);
  const pan = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const [pieces, setPieces] = useState<Piece[]>(initial?.pieces ?? []);
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState(initial?.name ?? "My table");
  const [error, setError] = useState("");
  const [ghost, setGhost] = useState<Pt | null>(null);
  const [finger, setFinger] = useState<{ x: number; y: number; kind: PieceKind } | null>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const toolDrag = useRef<PieceKind | null>(null);
  const piecesRef = useRef(pieces);
  const placeRef = useRef<(kind: PieceKind, world: Pt) => void>(() => {});
  piecesRef.current = pieces;

  function currentScale(): number {
    const canvas = canvasRef.current;
    if (!canvas || canvas.height < 1) return 0.2;
    const fit = Math.min(canvas.width / (TABLE.w + 160), canvas.height / (TABLE.h + 160));
    return fit * viewRef.current.zoom;
  }

  function clientToWorld(clientX: number, clientY: number): Pt | null {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * canvas.width;
    const y = ((clientY - rect.top) / rect.height) * canvas.height;
    const view = viewRef.current;
    const scale = currentScale();
    return { x: (x - canvas.width / 2) / scale + view.cx, y: (y - canvas.height / 2) / scale + view.cy };
  }

  function clampView() {
    const view = viewRef.current;
    const pad = 500;
    view.cx = Math.min(TABLE.x + TABLE.w + pad, Math.max(TABLE.x - pad, view.cx));
    view.cy = Math.min(TABLE.y + TABLE.h + pad, Math.max(TABLE.y - pad, view.cy));
  }

  function zoomAt(clientX: number, clientY: number, factor: number) {
    const before = clientToWorld(clientX, clientY);
    const view = viewRef.current;
    view.zoom = Math.min(6, Math.max(0.65, view.zoom * factor));
    const canvas = canvasRef.current;
    if (!canvas || !before) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * canvas.width;
    const y = ((clientY - rect.top) / rect.height) * canvas.height;
    const scale = currentScale();
    view.cx = before.x - (x - canvas.width / 2) / scale;
    view.cy = before.y - (y - canvas.height / 2) / scale;
    clampView();
  }

  function hit(world: Pt): Piece | null {
    const list = piecesRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const piece = list[i]!;
      const ends = pieceEnds(piece);
      if (ends) {
        if (ends.samples.some((p) => Math.hypot(p.x - world.x, p.y - world.y) < 78)) return piece;
      } else if (Math.hypot(piece.x - world.x, piece.y - world.y) < 48) return piece;
    }
    return null;
  }

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const fit = Math.min(w / (TABLE.w + 160), h / (TABLE.h + 160));
      const scale = fit * viewRef.current.zoom;
      const { cx, cy } = viewRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#140e0a";
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
      round(ctx, TABLE.x, TABLE.y, TABLE.w, TABLE.h, 72);
      ctx.fillStyle = "#c4843c";
      ctx.fill();
      ctx.strokeStyle = "#8a5a28";
      ctx.lineWidth = 18;
      ctx.stroke();
      const loop = previewLoop(piecesRef.current);
      if (loop.samples.length > 1) {
        ctx.beginPath();
        ctx.moveTo(loop.samples[0]!.x, loop.samples[0]!.y);
        for (const p of loop.samples) ctx.lineTo(p.x, p.y);
        if (loop.closed) ctx.closePath();
        ctx.strokeStyle = loop.closed ? "rgba(47, 163, 106, 0.9)" : "rgba(226, 59, 43, 0.9)";
        ctx.lineWidth = 10;
        ctx.stroke();
      }
      for (const piece of piecesRef.current) drawPiece(ctx, piece, piece.id === selected);
      if (ghost && toolDrag.current) {
        drawPiece(ctx, { id: "ghost", kind: toolDrag.current, x: ghost.x, y: ghost.y, rot: 0 }, false);
      }
      ctx.restore();
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [ghost, selected]);

  const selectedPiece = pieces.find((piece) => piece.id === selected) ?? null;

  function place(kind: PieceKind, world: Pt) {
    let piece: Piece = { id: pieceId(), kind, x: world.x, y: world.y, rot: 0 };
    if (pieceEnds(piece)) piece = snapPiece(piece, piecesRef.current);
    setPieces((prev) => settle([...prev, piece]));
    setSelected(piece.id);
    setError("");
  }
  placeRef.current = place;

  function endPointer(id: number) {
    fingers.current.delete(id);
    if (fingers.current.size < 2) pinchDist.current = null;
    if (fingers.current.size === 0) {
      drag.current = null;
      pan.current = null;
    }
  }

  useEffect(() => {
    const overTable = (event: PointerEvent) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return false;
      return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    };
    const point = (event: PointerEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
      const y = ((event.clientY - rect.top) / rect.height) * canvas.height;
      const view = viewRef.current;
      const scale = currentScale();
      return { x: (x - canvas.width / 2) / scale + view.cx, y: (y - canvas.height / 2) / scale + view.cy };
    };
    const move = (event: PointerEvent) => {
      const kind = toolDrag.current;
      if (!kind) return;
      event.preventDefault();
      setGhost(point(event));
      setFinger({ x: event.clientX, y: event.clientY, kind });
    };
    const up = (event: PointerEvent) => {
      const kind = toolDrag.current;
      if (!kind) return;
      toolDrag.current = null;
      const world = point(event);
      setGhost(null);
      setFinger(null);
      if (world && overTable(event)) placeRef.current(kind, world);
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);

  function save() {
    const layout: CustomLayout = {
      id: initial?.id ?? `custom-${pieceId()}`,
      name: name.trim() || "My table",
      pieces,
      shared: initial?.shared,
    };
    if (nameTaken(layout.name, layout.id)) {
      setError("That name is already used.");
      return;
    }
    const built = compileLayout(layout);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    onSave(layout);
  }

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-bg">
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <button type="button" onClick={onClose} className="toy-press h-11 rounded-xl bg-raised px-3 text-sm font-extrabold text-fg">
          Back
        </button>
        <input
          value={name}
          maxLength={24}
          aria-label="Track name"
          onChange={(event) => setName(event.target.value)}
          className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-raised px-3 font-extrabold text-fg outline-none"
        />
        <button type="button" onClick={save} className="toy-press h-11 rounded-xl bg-primary px-3 text-sm font-extrabold text-primary-fg">
          Save
        </button>
      </div>
      {error ? <p className="px-3 pb-1 text-sm font-bold text-accent">{error}</p> : null}
      <div className="relative min-h-0 flex-1">
        <canvas
          ref={canvasRef}
          className="h-full w-full touch-none"
          onPointerDown={(event) => {
            fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (fingers.current.size >= 2) {
              drag.current = null;
              pan.current = null;
              pinchDist.current = spanOf(fingers.current);
              return;
            }
            if (toolDrag.current) return;
            const world = clientToWorld(event.clientX, event.clientY);
            if (!world) return;
            const piece = hit(world);
            setSelected(piece?.id ?? null);
            event.currentTarget.setPointerCapture(event.pointerId);
            if (!piece) {
              pan.current = { x: event.clientX, y: event.clientY, cx: viewRef.current.cx, cy: viewRef.current.cy };
              return;
            }
            drag.current = { id: piece.id, dx: piece.x - world.x, dy: piece.y - world.y };
          }}
          onPointerMove={(event) => {
            if (fingers.current.has(event.pointerId)) {
              fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            }
            if (fingers.current.size >= 2 && pinchDist.current) {
              const dist = spanOf(fingers.current);
              const mid = midOf(fingers.current);
              if (dist > 12 && mid) {
                zoomAt(mid.x, mid.y, dist / pinchDist.current);
                pinchDist.current = dist;
              }
              return;
            }
            if (pan.current) {
              const canvas = canvasRef.current;
              if (!canvas) return;
              const rect = canvas.getBoundingClientRect();
              const scale = currentScale();
              const dx = ((event.clientX - pan.current.x) / rect.width) * canvas.width;
              const dy = ((event.clientY - pan.current.y) / rect.height) * canvas.height;
              viewRef.current.cx = pan.current.cx - dx / scale;
              viewRef.current.cy = pan.current.cy - dy / scale;
              clampView();
              return;
            }
            const moving = drag.current;
            if (!moving) return;
            const world = clientToWorld(event.clientX, event.clientY);
            if (!world) return;
            setPieces((prev) => {
              const moved = prev.map((piece) => {
                if (piece.id !== moving.id) return piece;
                if (piece.joint) return aimAroundJoint(piece, prev, world);
                const next = { ...piece, x: world.x + moving.dx, y: world.y + moving.dy };
                return pieceEnds(next) ? snapPiece(next, prev) : next;
              });
              return settle(moved);
            });
          }}
          onPointerUp={(event) => endPointer(event.pointerId)}
          onPointerCancel={(event) => endPointer(event.pointerId)}
          onWheel={(event) => {
            event.preventDefault();
            zoomAt(event.clientX, event.clientY, event.deltaY < 0 ? 1.12 : 0.89);
          }}
        />
        <div className="absolute top-3 right-3 flex flex-col gap-2">
          <button
            type="button"
            aria-label="Zoom in"
            className="grid h-14 w-14 touch-none place-items-center rounded-2xl border border-border bg-surface text-fg select-none [-webkit-touch-callout:none]"
            onPointerDown={(event) => event.preventDefault()}
            onPointerUp={(event) => {
              event.preventDefault();
              const canvas = canvasRef.current;
              if (!canvas) return;
              const rect = canvas.getBoundingClientRect();
              zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.25);
            }}
            onContextMenu={(event) => event.preventDefault()}
          >
            <ZoomMark plus />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            className="grid h-14 w-14 touch-none place-items-center rounded-2xl border border-border bg-surface text-fg select-none [-webkit-touch-callout:none]"
            onPointerDown={(event) => event.preventDefault()}
            onPointerUp={(event) => {
              event.preventDefault();
              const canvas = canvasRef.current;
              if (!canvas) return;
              const rect = canvas.getBoundingClientRect();
              zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 0.8);
            }}
            onContextMenu={(event) => event.preventDefault()}
          >
            <ZoomMark plus={false} />
          </button>
        </div>
      </div>
      {selectedPiece ? (
        <div className="flex items-center justify-center gap-4 px-3 py-2">
          <Dial
            rot={selectedPiece.rot}
            onRot={(rot) =>
              setPieces((prev) =>
                settle(prev.map((piece) => (piece.id === selectedPiece.id ? pivotPiece(piece, rot, prev) : piece))),
              )
            }
          />
          <div
            role="button"
            aria-label="Detach part"
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onPointerUp={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setPieces((prev) => detachPiece(prev, selectedPiece.id));
            }}
            onContextMenu={(event) => event.preventDefault()}
            className="grid h-16 w-16 touch-none place-items-center rounded-2xl border border-border bg-raised text-fg select-none [-webkit-touch-callout:none]"
          >
            <DetachIcon />
          </div>
          <button
            type="button"
            aria-label="Remove part"
            onClick={() => {
              const id = selectedPiece.id;
              setPieces((prev) => prev.filter((piece) => piece.id !== id).map((piece) => (piece.joint?.otherId === id ? { ...piece, joint: undefined } : piece)));
              setSelected(null);
            }}
            className="toy-press grid h-16 w-16 place-items-center rounded-2xl bg-primary text-primary-fg"
          >
            <TrashIcon />
          </button>
        </div>
      ) : (
        <p className="px-3 py-2 text-center text-sm text-muted">Snap an end to keep it attached. The dial turns around that joint.</p>
      )}
      <div className="flex flex-wrap justify-center gap-2 px-3 pt-1 pb-safe select-none [-webkit-touch-callout:none] [-webkit-user-select:none]">
        {TOOLS.map((tool) => (
          <div
            key={tool.kind}
            role="button"
            aria-label={tool.label}
            className="grid h-[4.5rem] w-[4.5rem] shrink-0 touch-none place-items-center rounded-2xl border border-border bg-raised"
            onPointerDown={(event) => {
              event.preventDefault();
              toolDrag.current = tool.kind;
              setFinger({ x: event.clientX, y: event.clientY, kind: tool.kind });
              setGhost(clientToWorld(event.clientX, event.clientY));
            }}
            onContextMenu={(event) => event.preventDefault()}
          >
            <Thumb kind={tool.kind} />
          </div>
        ))}
      </div>
      {finger ? (
        <div className="pointer-events-none fixed z-50" style={{ left: finger.x - 36, top: finger.y - 72 }}>
          <Thumb kind={finger.kind} />
        </div>
      ) : null}
    </div>
  );
}

function spanOf(fingers: Map<number, { x: number; y: number }>): number {
  const pts = [...fingers.values()];
  if (pts.length < 2) return 0;
  return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
}

function midOf(fingers: Map<number, { x: number; y: number }>): { x: number; y: number } | null {
  const pts = [...fingers.values()];
  if (pts.length < 2) return null;
  return { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
}

function ZoomMark({ plus }: { plus: boolean }) {
  return (
    <svg viewBox="0 0 64 64" className="pointer-events-none h-8 w-8" aria-hidden>
      <path d="M14 32 H50" stroke="currentColor" strokeWidth="6" strokeLinecap="round" />
      {plus ? <path d="M32 14 V50" stroke="currentColor" strokeWidth="6" strokeLinecap="round" /> : null}
    </svg>
  );
}

function Dial({ rot, onRot }: { rot: number; onRot: (rot: number) => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const setFromEvent = (event: { clientX: number; clientY: number }) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    onRot(Math.atan2(-dx, -dy));
  };
  return (
    <div
      ref={ref}
      aria-label="Rotate part"
      className="relative h-24 w-24 touch-none rounded-full border-2 border-accent bg-raised"
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setFromEvent(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) setFromEvent(event);
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <span
        className="absolute top-2 left-1/2 h-10 w-2 -translate-x-1/2 rounded-full bg-accent"
        style={{ transform: `translateX(-50%) rotate(${-rot}rad)`, transformOrigin: "50% 40px" }}
      />
    </div>
  );
}

function round(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawPiece(ctx: CanvasRenderingContext2D, piece: Piece, selected: boolean) {
  const ends = pieceEnds(piece);
  ctx.save();
  if (ends) {
    ctx.beginPath();
    ctx.moveTo(ends.samples[0]!.x, ends.samples[0]!.y);
    for (const p of ends.samples) ctx.lineTo(p.x, p.y);
    ctx.strokeStyle = selected ? "#f0c14a" : "rgba(90, 52, 24, 0.55)";
    ctx.lineWidth = 150;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.strokeStyle = selected ? "#fff6df" : "#f4ecdf";
    ctx.lineWidth = 8;
    ctx.stroke();
    if (piece.kind === "jump" || piece.kind === "start") {
      const mid = ends.samples[Math.floor(ends.samples.length / 2)]!;
      const entry = ends.samples[0]!;
      const exit = ends.samples[ends.samples.length - 1]!;
      if (piece.kind === "jump") {
        ctx.fillStyle = "#140e0a";
        ctx.beginPath();
        ctx.arc(mid.x, mid.y, 36, 0, Math.PI * 2);
        ctx.fill();
        drawDirArrow(ctx, mix(entry, mid, 0.55), mix(entry, mid, 0.92), "#f0c14a");
      } else {
        drawCheckers(ctx, mid, piece.rot);
        drawDirArrow(ctx, mix(mid, exit, 0.15), mix(mid, exit, 0.7), "#f0c14a");
      }
    }
    if (piece.joint) {
      const hinge = piece.joint ? endPoint(piece, piece.joint.end) : null;
      if (hinge) {
        ctx.fillStyle = "#f0c14a";
        ctx.beginPath();
        ctx.arc(hinge.x, hinge.y, 10, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (piece.kind === "boost") {
    ctx.translate(piece.x, piece.y);
    ctx.fillStyle = selected ? "#fff6df" : "rgba(240, 193, 74, 0.95)";
    ctx.beginPath();
    ctx.arc(0, 0, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#7a5a10";
    ctx.fillRect(-4, -12, 8, 24);
    if (selected) {
      ctx.strokeStyle = "#f0c14a";
      ctx.lineWidth = 4;
      ctx.stroke();
    }
  } else if (piece.kind === "block") {
    drawCurb(ctx, piece.x, piece.y, 22);
    if (selected) {
      ctx.strokeStyle = "#f0c14a";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(piece.x, piece.y, 28, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else {
    drawProp(ctx, { kind: piece.kind as PropKind, x: piece.x, y: piece.y, rot: piece.rot, scale: 1 });
    if (selected) {
      ctx.strokeStyle = "#f0c14a";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(piece.x, piece.y, 40, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function Thumb({ kind }: { kind: PieceKind }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const size = 96;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = "#c4843c";
    round(ctx, 2, 2, size - 4, size - 4, 18);
    ctx.fill();
    ctx.save();
    ctx.translate(size / 2, size / 2);
    const ends = pieceEnds({ id: "thumb", kind, x: 0, y: 0, rot: 0 });
    if (ends) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of ends.samples) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      const span = Math.max(maxX - minX, maxY - minY, 1);
      ctx.scale(70 / span, 70 / span);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(ends.samples[0]!.x, ends.samples[0]!.y);
      for (const p of ends.samples) ctx.lineTo(p.x, p.y);
      ctx.strokeStyle = "rgba(90, 52, 24, 0.55)";
      ctx.lineWidth = 150;
      ctx.stroke();
      ctx.strokeStyle = "#f4ecdf";
      ctx.lineWidth = 10;
      ctx.stroke();
      if (kind === "jump") {
        const mid = ends.samples[Math.floor(ends.samples.length / 2)]!;
        const entry = ends.samples[0]!;
        ctx.fillStyle = "#140e0a";
        ctx.beginPath();
        ctx.arc(mid.x, mid.y, 36, 0, Math.PI * 2);
        ctx.fill();
        drawDirArrow(ctx, mix(entry, mid, 0.45), mix(entry, mid, 0.92), "#f0c14a");
      }
      if (kind === "start") {
        const mid = ends.samples[Math.floor(ends.samples.length / 2)]!;
        const exit = ends.samples[ends.samples.length - 1]!;
        drawCheckers(ctx, mid, 0);
        drawDirArrow(ctx, mix(mid, exit, 0.05), mix(mid, exit, 0.85), "#f0c14a");
      }
    } else if (kind === "boost") {
      ctx.fillStyle = "#f0c14a";
      ctx.beginPath();
      ctx.arc(0, 0, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff7df";
      ctx.fillRect(-5, -14, 10, 28);
    } else if (kind === "block") {
      drawCurb(ctx, 0, 0, 20);
    } else {
      ctx.scale(0.5, 0.5);
      drawProp(ctx, { kind: kind as PropKind, x: 0, y: 0, rot: 0, scale: 1 });
    }
    ctx.restore();
  }, [kind]);
  return <canvas ref={ref} className="pointer-events-none h-14 w-14" aria-hidden />;
}

function mix(a: { x: number; y: number }, b: { x: number; y: number }, t: number) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function drawDirArrow(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number },
  color: string,
) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 14;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x - ux * 8, to.y - uy * 8);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - ux * 34 + px * 18, to.y - uy * 34 + py * 18);
  ctx.lineTo(to.x - ux * 34 - px * 18, to.y - uy * 34 - py * 18);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawCheckers(ctx: CanvasRenderingContext2D, mid: { x: number; y: number }, rot: number) {
  const f = { x: -Math.sin(rot), y: -Math.cos(rot) };
  const r = { x: Math.cos(rot), y: -Math.sin(rot) };
  const across = 150;
  const along = 18;
  const cells = 6;
  for (let i = 0; i < cells; i++) {
    const t = -0.5 + (i + 0.5) / cells;
    ctx.fillStyle = i % 2 === 0 ? "#f4ecdf" : "#1c130e";
    ctx.beginPath();
    const cx = mid.x + r.x * t * across;
    const cy = mid.y + r.y * t * across;
    ctx.moveTo(cx - r.x * (across / cells) * 0.5 - f.x * along, cy - r.y * (across / cells) * 0.5 - f.y * along);
    ctx.lineTo(cx + r.x * (across / cells) * 0.5 - f.x * along, cy + r.y * (across / cells) * 0.5 - f.y * along);
    ctx.lineTo(cx + r.x * (across / cells) * 0.5 + f.x * along, cy + r.y * (across / cells) * 0.5 + f.y * along);
    ctx.lineTo(cx - r.x * (across / cells) * 0.5 + f.x * along, cy - r.y * (across / cells) * 0.5 + f.y * along);
    ctx.fill();
  }
}

function DetachIcon() {
  return (
    <svg viewBox="0 0 64 64" className="pointer-events-none h-8 w-8" aria-hidden>
      <path d="M18 40 L28 30 M36 22 L46 12" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
      <path d="M16 28 H28 V40 M48 24 H36 V12" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 64 64" className="pointer-events-none h-8 w-8" aria-hidden>
      <path d="M18 22 H46 M26 22 V16 H38 V22 M24 26 L26 50 H38 L40 26" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}
