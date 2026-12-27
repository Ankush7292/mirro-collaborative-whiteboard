import {
  DEFAULT_OBJECT_STYLE,
  type BatchMutationOp,
  type BoardObject,
  type BoardObjectType,
} from '@mirro/shared';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { nanoid } from 'nanoid';
import type { BoardSyncClient, PeerPresence } from '../lib/yjsClient';
import {
  renderBoardScene,
  screenToWorld,
  worldToScreen,
  type Camera,
  type ConnectorDraft,
} from './renderer';
import {
  BoardSpatialIndex,
  getConnectorEndpoints,
  getFrameChildIds,
  getSelectionBounds,
  hitTestResizeHandle,
  type RectBounds,
  type ResizeHandle,
} from './spatialIndex';

export type CanvasTool =
  | 'select'
  | 'pan'
  | 'sticky'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'connector'
  | 'frame';

export interface BoardCanvasHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  fitToContent: () => void;
  getViewportCenter: () => { x: number; y: number };
  getCamera: () => Camera;
}

interface BoardCanvasProps {
  syncClient: BoardSyncClient | null;
  objects: BoardObject[];
  peers: PeerPresence[];
  canEdit: boolean;
  tool: CanvasTool;
  onToolChange: (tool: CanvasTool) => void;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onZoomChange: (zoom: number) => void;
  commentCounts?: Map<string, number>;
}

type DragMode =
  | { type: 'none' }
  | { type: 'pan'; startScreenX: number; startScreenY: number; startCamX: number; startCamY: number }
  | {
      type: 'move';
      startWorldX: number;
      startWorldY: number;
      initialPositions: Map<
        string,
        { x: number; y: number; endX?: number | null; endY?: number | null }
      >;
    }
  | {
      type: 'resize';
      objectId: string;
      handle: ResizeHandle;
      startWorldX: number;
      startWorldY: number;
      origX: number;
      origY: number;
      origW: number;
      origH: number;
    }
  | { type: 'marquee'; startWorldX: number; startWorldY: number; currWorldX: number; currWorldY: number }
  | {
      type: 'create';
      objectType: Exclude<BoardObjectType, 'connector'>;
      startWorldX: number;
      startWorldY: number;
      createdId: string;
    }
  | { type: 'connector'; draft: ConnectorDraft };

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 4.0;

export const BoardCanvas = forwardRef<BoardCanvasHandle, BoardCanvasProps>(function BoardCanvas(
  {
    syncClient,
    objects,
    peers,
    canEdit,
    tool,
    onToolChange,
    selectedIds,
    onSelectionChange,
    onZoomChange,
    commentCounts,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const spatialRef = useRef<BoardSpatialIndex>(new BoardSpatialIndex());
  const cameraRef = useRef<Camera>({ x: -420, y: -260, zoom: 1 });
  const sizeRef = useRef<{ width: number; height: number }>({ width: 1200, height: 800 });
  const dragRef = useRef<DragMode>({ type: 'none' });
  const hoveredIdRef = useRef<string | null>(null);
  const spacePressedRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const lastDragMutateAtRef = useRef(0);
  const lastDragWorldRef = useRef<{ x: number; y: number } | null>(null);

  const selectedSetRef = useRef<Set<string>>(new Set(selectedIds));
  selectedSetRef.current = new Set(selectedIds);

  const peersRef = useRef<PeerPresence[]>(peers);
  peersRef.current = peers;

  const commentCountsRef = useRef<Map<string, number> | undefined>(commentCounts);
  commentCountsRef.current = commentCounts;

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [cursorStyle, setCursorStyle] = useState('default');
  const [, setOverlayTick] = useState(0);

  const editingIdRef = useRef<string | null>(null);
  editingIdRef.current = editingId;

  // Rebuild RBush spatial index whenever Yjs objects change
  spatialRef.current.rebuild(objects);

  const scheduleRender = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const { width, height } = sizeRef.current;
      const targetW = Math.max(1, Math.floor(width * dpr));
      const targetH = Math.max(1, Math.floor(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const drag = dragRef.current;
      const marquee: RectBounds | null =
        drag.type === 'marquee'
          ? {
              minX: drag.startWorldX,
              minY: drag.startWorldY,
              maxX: drag.currWorldX,
              maxY: drag.currWorldY,
            }
          : null;

      renderBoardScene(ctx, {
        camera: cameraRef.current,
        width,
        height,
        spatialIndex: spatialRef.current,
        selectedIds: selectedSetRef.current,
        editingId: editingIdRef.current,
        hoveredId: hoveredIdRef.current,
        marquee,
        connectorDraft: drag.type === 'connector' ? drag.draft : null,
        peers: peersRef.current,
        commentCounts: commentCountsRef.current,
      });

      ctx.restore();
    });
  }, []);

  // Re-render whenever reactive state updates; cancel inline edit if deleted remotely
  useEffect(() => {
    if (editingId && !spatialRef.current.byId.has(editingId)) {
      setEditingId(null);
    }
    scheduleRender();
  }, [objects, peers, selectedIds, editingId, commentCounts, scheduleRender]);

  // Sync awareness selection
  useEffect(() => {
    syncClient?.setSelection(selectedIds);
  }, [syncClient, selectedIds]);

  // ResizeObserver for crisp HiDPI canvas sizing
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      sizeRef.current = { width: rect.width, height: rect.height };
      scheduleRender();
    };
    updateSize();

    const ro = new ResizeObserver(updateSize);
    ro.observe(container);
    return () => {
      ro.disconnect();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scheduleRender]);

  const applyZoom = useCallback(
    (nextZoomRaw: number, pivotScreenX?: number, pivotScreenY?: number) => {
      const cam = cameraRef.current;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoomRaw));
      const sx = pivotScreenX ?? sizeRef.current.width / 2;
      const sy = pivotScreenY ?? sizeRef.current.height / 2;

      const worldBefore = screenToWorld(sx, sy, cam);
      cam.zoom = nextZoom;
      cam.x = worldBefore.x - sx / nextZoom;
      cam.y = worldBefore.y - sy / nextZoom;

      onZoomChange(nextZoom);
      if (editingIdRef.current) setOverlayTick((t) => t + 1);
      scheduleRender();
    },
    [onZoomChange, scheduleRender],
  );

  const fitToContent = useCallback(() => {
    const bounds = spatialRef.current.getAllObjectsBounds();
    const { width, height } = sizeRef.current;
    if (!bounds) {
      cameraRef.current = { x: -width / 2, y: -height / 2, zoom: 1 };
      onZoomChange(1);
      scheduleRender();
      return;
    }

    const contentW = Math.max(bounds.maxX - bounds.minX, 100);
    const contentH = Math.max(bounds.maxY - bounds.minY, 100);
    const pad = 96;
    const zoom = Math.max(
      MIN_ZOOM,
      Math.min(1.5, Math.min((width - pad * 2) / contentW, (height - pad * 2) / contentH)),
    );
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    cameraRef.current = {
      x: cx - width / (2 * zoom),
      y: cy - height / (2 * zoom),
      zoom,
    };
    onZoomChange(zoom);
    scheduleRender();
  }, [onZoomChange, scheduleRender]);

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => applyZoom(cameraRef.current.zoom * 1.25),
      zoomOut: () => applyZoom(cameraRef.current.zoom / 1.25),
      resetZoom: () => applyZoom(1),
      fitToContent,
      getViewportCenter: () => {
        const { width, height } = sizeRef.current;
        return screenToWorld(width / 2, height / 2, cameraRef.current);
      },
      getCamera: () => ({ ...cameraRef.current }),
    }),
    [applyZoom, fitToContent],
  );

  // Wheel zoom & trackpad pan (non-passive listener so preventDefault works cleanly)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (e.shiftKey) {
        // Horizontal pan with Shift+wheel
        cameraRef.current.x += e.deltaY / cameraRef.current.zoom;
        if (editingIdRef.current) setOverlayTick((t) => t + 1);
        scheduleRender();
        return;
      }

      const factor = Math.exp(-e.deltaY * 0.0018);
      applyZoom(cameraRef.current.zoom * factor, sx, sy);
    };

    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, [applyZoom, scheduleRender]);

  const startTextEditing = useCallback(
    (obj: BoardObject) => {
      if (!canEdit) return;
      setEditingId(obj.id);
      setEditingText(obj.text);
      window.setTimeout(() => {
        textareaRef.current?.focus();
        textareaRef.current?.select();
      }, 10);
    },
    [canEdit],
  );

  const commitTextEditing = useCallback(() => {
    const id = editingIdRef.current;
    if (!id) return;
    if (syncClient && canEdit) {
      syncClient.patchObject(id, { text: editingText });
      syncClient.stopUndoCapture();
    }
    setEditingId(null);
  }, [canEdit, editingText, syncClient]);

  // Global keyboard shortcuts
  useEffect(() => {
    const isTypingTarget = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;

      if (e.code === 'Space') {
        spacePressedRef.current = true;
        setCursorStyle('grab');
        return;
      }

      const mod = e.metaKey || e.ctrlKey;

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) syncClient?.redo();
        else syncClient?.undo();
        return;
      }

      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        syncClient?.redo();
        return;
      }

      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        onSelectionChange(spatialRef.current.getOrderedObjects().map((o) => o.id));
        return;
      }

      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (!canEdit || !syncClient || selectedSetRef.current.size === 0) return;
        const ops: BatchMutationOp[] = [];
        const newIds: string[] = [];
        for (const id of selectedSetRef.current) {
          const orig = spatialRef.current.byId.get(id);
          if (!orig) continue;
          const newId = nanoid(12);
          newIds.push(newId);
          ops.push({
            op: 'create',
            object: {
              ...orig,
              id: newId,
              x: orig.x + 28,
              y: orig.y + 28,
              endX: orig.endX != null ? orig.endX + 28 : null,
              endY: orig.endY != null ? orig.endY + 28 : null,
              fromId: null,
              toId: null,
              updatedAt: Date.now(),
            },
          });
        }
        syncClient.applyBatch(ops);
        syncClient.stopUndoCapture();
        onSelectionChange(newIds);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit && syncClient) {
        const ids = Array.from(selectedSetRef.current);
        if (ids.length > 0) {
          e.preventDefault();
          syncClient.deleteObjects(ids);
          syncClient.stopUndoCapture();
          onSelectionChange([]);
        }
        return;
      }

      if (e.key === 'Enter' && canEdit && selectedSetRef.current.size === 1) {
        const sole = spatialRef.current.byId.get(Array.from(selectedSetRef.current)[0]!);
        if (sole) {
          e.preventDefault();
          startTextEditing(sole);
        }
        return;
      }

      if (e.key === 'Escape') {
        onSelectionChange([]);
        onToolChange('select');
        return;
      }

      if (e.shiftKey && e.key === '!') {
        fitToContent();
        return;
      }
      if (e.shiftKey && e.key === ')') {
        applyZoom(1);
        return;
      }

      if (!mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'v') onToolChange('select');
        else if (k === 'h') onToolChange('pan');
        else if (canEdit && k === 's') onToolChange('sticky');
        else if (canEdit && k === 'r') onToolChange('rect');
        else if (canEdit && k === 'o') onToolChange('ellipse');
        else if (canEdit && k === 't') onToolChange('text');
        else if (canEdit && k === 'c') onToolChange('connector');
        else if (canEdit && k === 'f') onToolChange('frame');
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spacePressedRef.current = false;
        setCursorStyle(tool === 'pan' ? 'grab' : 'default');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [applyZoom, canEdit, fitToContent, onSelectionChange, onToolChange, startTextEditing, syncClient, tool]);

  const getPointerCoords = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = screenToWorld(sx, sy, cameraRef.current);
    return { sx, sy, wx: world.x, wy: world.y };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (editingIdRef.current) {
      commitTextEditing();
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);

    const { sx, sy, wx, wy } = getPointerCoords(e);

    // Middle-click, Space+drag, or Pan tool
    if (e.button === 1 || tool === 'pan' || spacePressedRef.current) {
      dragRef.current = {
        type: 'pan',
        startScreenX: sx,
        startScreenY: sy,
        startCamX: cameraRef.current.x,
        startCamY: cameraRef.current.y,
      };
      setCursorStyle('grabbing');
      return;
    }

    if (e.button !== 0) return;

    // Connector creation tool
    if (tool === 'connector' && canEdit) {
      const hit = spatialRef.current.hitTestPoint(wx, wy, cameraRef.current.zoom);
      const fromObj = hit && hit.type !== 'connector' ? hit : null;
      const x1 = fromObj ? fromObj.x + fromObj.w / 2 : wx;
      const y1 = fromObj ? fromObj.y + fromObj.h / 2 : wy;
      dragRef.current = {
        type: 'connector',
        draft: {
          fromId: fromObj?.id ?? null,
          x1,
          y1,
          x2: wx,
          y2: wy,
          hoverTargetId: null,
        },
      };
      scheduleRender();
      return;
    }

    // Shape / sticky / text / frame creation tools
    if (
      canEdit &&
      syncClient &&
      (tool === 'sticky' || tool === 'rect' || tool === 'ellipse' || tool === 'text' || tool === 'frame')
    ) {
      const defaults = DEFAULT_OBJECT_STYLE[tool];
      const created = syncClient.createObject({
        type: tool,
        x: Math.round(wx - defaults.w / 2),
        y: Math.round(wy - defaults.h / 2),
        w: defaults.w,
        h: defaults.h,
        text: tool === 'frame' ? 'New Frame' : '',
      });
      if (created) {
        onSelectionChange([created.id]);
        dragRef.current = {
          type: 'create',
          objectType: tool,
          startWorldX: wx,
          startWorldY: wy,
          createdId: created.id,
        };
      }
      return;
    }

    // Select tool: check resize handles on single selected non-connector object first
    if (canEdit && selectedSetRef.current.size === 1) {
      const soleId = Array.from(selectedSetRef.current)[0]!;
      const soleObj = spatialRef.current.byId.get(soleId);
      if (soleObj && soleObj.type !== 'connector') {
        const bounds = getSelectionBounds(selectedSetRef.current, spatialRef.current.byId);
        if (bounds) {
          const handle = hitTestResizeHandle(wx, wy, bounds, cameraRef.current.zoom);
          if (handle) {
            dragRef.current = {
              type: 'resize',
              objectId: soleObj.id,
              handle,
              startWorldX: wx,
              startWorldY: wy,
              origX: soleObj.x,
              origY: soleObj.y,
              origW: soleObj.w,
              origH: soleObj.h,
            };
            return;
          }
        }
      }
    }

    // Hit-test board objects
    const hit = spatialRef.current.hitTestPoint(wx, wy, cameraRef.current.zoom);
    if (hit) {
      let nextSelection: string[];
      if (e.shiftKey) {
        const nextSet = new Set(selectedSetRef.current);
        if (nextSet.has(hit.id)) nextSet.delete(hit.id);
        else nextSet.add(hit.id);
        nextSelection = Array.from(nextSet);
      } else if (selectedSetRef.current.has(hit.id)) {
        nextSelection = Array.from(selectedSetRef.current);
      } else {
        nextSelection = [hit.id];
      }
      onSelectionChange(nextSelection);

      if (canEdit) {
        // Include children of any selected frame so frames move their contents seamlessly
        const movingIds = new Set<string>(nextSelection);
        const allObjs = spatialRef.current.getOrderedObjects();
        for (const id of nextSelection) {
          const obj = spatialRef.current.byId.get(id);
          if (obj?.type === 'frame') {
            for (const childId of getFrameChildIds(obj, allObjs)) {
              movingIds.add(childId);
            }
          }
        }

        const initialPositions = new Map<
          string,
          { x: number; y: number; endX?: number | null; endY?: number | null }
        >();
        for (const id of movingIds) {
          const obj = spatialRef.current.byId.get(id);
          if (!obj) continue;
          initialPositions.set(id, {
            x: obj.x,
            y: obj.y,
            endX: obj.endX,
            endY: obj.endY,
          });
        }

        dragRef.current = {
          type: 'move',
          startWorldX: wx,
          startWorldY: wy,
          initialPositions,
        };
      }
      return;
    }

    // Empty space -> start marquee selection
    if (!e.shiftKey) {
      onSelectionChange([]);
    }
    dragRef.current = {
      type: 'marquee',
      startWorldX: wx,
      startWorldY: wy,
      currWorldX: wx,
      currWorldY: wy,
    };
    scheduleRender();
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const { sx, sy, wx, wy } = getPointerCoords(e);
    syncClient?.setCursor({ x: Math.round(wx), y: Math.round(wy) });

    const drag = dragRef.current;

    if (drag.type === 'pan') {
      cameraRef.current.x = drag.startCamX - (sx - drag.startScreenX) / cameraRef.current.zoom;
      cameraRef.current.y = drag.startCamY - (sy - drag.startScreenY) / cameraRef.current.zoom;
      if (editingIdRef.current) setOverlayTick((t) => t + 1);
      scheduleRender();
      return;
    }

    if (drag.type === 'move' && syncClient && canEdit) {
      lastDragWorldRef.current = { x: wx, y: wy };
      const now = performance.now();
      if (now - lastDragMutateAtRef.current < 16) return;
      lastDragMutateAtRef.current = now;

      const dx = wx - drag.startWorldX;
      const dy = wy - drag.startWorldY;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

      const ops: BatchMutationOp[] = [];
      drag.initialPositions.forEach((orig, id) => {
        const obj = spatialRef.current.byId.get(id);
        if (!obj) return;
        if (obj.type === 'connector' && !obj.fromId && !obj.toId) {
          ops.push({
            op: 'patch',
            id,
            patch: {
              x: Math.round(orig.x + dx),
              y: Math.round(orig.y + dy),
              endX: Math.round((orig.endX ?? orig.x + obj.w) + dx),
              endY: Math.round((orig.endY ?? orig.y + obj.h) + dy),
            },
          });
        } else if (obj.type !== 'connector') {
          ops.push({
            op: 'patch',
            id,
            patch: {
              x: Math.round(orig.x + dx),
              y: Math.round(orig.y + dy),
            },
          });
        }
      });
      if (ops.length > 0) {
        syncClient.applyBatch(ops);
      }
      return;
    }

    if (drag.type === 'resize' && syncClient && canEdit) {
      lastDragWorldRef.current = { x: wx, y: wy };
      const now = performance.now();
      if (now - lastDragMutateAtRef.current < 16) return;
      lastDragMutateAtRef.current = now;

      const dx = wx - drag.startWorldX;
      const dy = wy - drag.startWorldY;
      const minW = 48;
      const minH = 32;

      let nx = drag.origX;
      let ny = drag.origY;
      let nw = drag.origW;
      let nh = drag.origH;

      if (drag.handle.includes('e')) {
        nw = Math.max(minW, drag.origW + dx);
      }
      if (drag.handle.includes('s')) {
        nh = Math.max(minH, drag.origH + dy);
      }
      if (drag.handle.includes('w')) {
        const clampedDx = Math.min(dx, drag.origW - minW);
        nx = drag.origX + clampedDx;
        nw = drag.origW - clampedDx;
      }
      if (drag.handle.includes('n')) {
        const clampedDy = Math.min(dy, drag.origH - minH);
        ny = drag.origY + clampedDy;
        nh = drag.origH - clampedDy;
      }

      syncClient.patchObject(drag.objectId, {
        x: Math.round(nx),
        y: Math.round(ny),
        w: Math.round(nw),
        h: Math.round(nh),
      });
      return;
    }

    if (drag.type === 'create' && syncClient && canEdit) {
      const dist = Math.hypot(wx - drag.startWorldX, wy - drag.startWorldY);
      if (dist > 14) {
        const nx = Math.min(drag.startWorldX, wx);
        const ny = Math.min(drag.startWorldY, wy);
        const nw = Math.max(60, Math.abs(wx - drag.startWorldX));
        const nh = Math.max(40, Math.abs(wy - drag.startWorldY));
        syncClient.patchObject(drag.createdId, {
          x: Math.round(nx),
          y: Math.round(ny),
          w: Math.round(nw),
          h: Math.round(nh),
        });
      }
      return;
    }

    if (drag.type === 'connector') {
      const hit = spatialRef.current.hitTestPoint(wx, wy, cameraRef.current.zoom);
      const target =
        hit && hit.type !== 'connector' && hit.id !== drag.draft.fromId ? hit : null;
      drag.draft.x2 = target ? target.x + target.w / 2 : wx;
      drag.draft.y2 = target ? target.y + target.h / 2 : wy;
      drag.draft.hoverTargetId = target?.id ?? null;
      scheduleRender();
      return;
    }

    if (drag.type === 'marquee') {
      drag.currWorldX = wx;
      drag.currWorldY = wy;
      scheduleRender();
      return;
    }

    // Hover feedback & resize cursor
    const hit = spatialRef.current.hitTestPoint(wx, wy, cameraRef.current.zoom);
    const prevHover = hoveredIdRef.current;
    hoveredIdRef.current = hit?.id ?? null;
    if (prevHover !== hoveredIdRef.current) {
      scheduleRender();
    }

    if (spacePressedRef.current || tool === 'pan') {
      setCursorStyle('grab');
    } else if (tool !== 'select') {
      setCursorStyle('crosshair');
    } else if (canEdit && selectedSetRef.current.size === 1) {
      const soleId = Array.from(selectedSetRef.current)[0]!;
      const soleObj = spatialRef.current.byId.get(soleId);
      const bounds =
        soleObj && soleObj.type !== 'connector'
          ? getSelectionBounds(selectedSetRef.current, spatialRef.current.byId)
          : null;
      const handle = bounds ? hitTestResizeHandle(wx, wy, bounds, cameraRef.current.zoom) : null;
      if (handle) {
        const cursorMap: Record<ResizeHandle, string> = {
          nw: 'nwse-resize',
          se: 'nwse-resize',
          ne: 'nesw-resize',
          sw: 'nesw-resize',
          n: 'ns-resize',
          s: 'ns-resize',
          e: 'ew-resize',
          w: 'ew-resize',
        };
        setCursorStyle(cursorMap[handle]);
      } else {
        setCursorStyle(hit ? 'move' : 'default');
      }
    } else {
      setCursorStyle(hit ? 'pointer' : 'default');
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (canvas?.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    const drag = dragRef.current;
    dragRef.current = { type: 'none' };

    if (drag.type === 'pan') {
      setCursorStyle(tool === 'pan' || spacePressedRef.current ? 'grab' : 'default');
      return;
    }

    if (drag.type === 'move' && syncClient && canEdit) {
      const finalPt = lastDragWorldRef.current;
      lastDragWorldRef.current = null;
      if (finalPt) {
        const dx = finalPt.x - drag.startWorldX;
        const dy = finalPt.y - drag.startWorldY;
        if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
          const ops: BatchMutationOp[] = [];
          drag.initialPositions.forEach((orig, id) => {
            const obj = spatialRef.current.byId.get(id);
            if (!obj) return;
            if (obj.type === 'connector' && !obj.fromId && !obj.toId) {
              ops.push({
                op: 'patch',
                id,
                patch: {
                  x: Math.round(orig.x + dx),
                  y: Math.round(orig.y + dy),
                  endX: Math.round((orig.endX ?? orig.x + obj.w) + dx),
                  endY: Math.round((orig.endY ?? orig.y + obj.h) + dy),
                },
              });
            } else if (obj.type !== 'connector') {
              ops.push({
                op: 'patch',
                id,
                patch: { x: Math.round(orig.x + dx), y: Math.round(orig.y + dy) },
              });
            }
          });
          if (ops.length > 0) syncClient.applyBatch(ops);
        }
      }
      syncClient.stopUndoCapture();
      return;
    }

    if (drag.type === 'resize' && syncClient && canEdit) {
      const finalPt = lastDragWorldRef.current;
      lastDragWorldRef.current = null;
      if (finalPt) {
        const dx = finalPt.x - drag.startWorldX;
        const dy = finalPt.y - drag.startWorldY;
        const minW = 48;
        const minH = 32;
        let nx = drag.origX;
        let ny = drag.origY;
        let nw = drag.origW;
        let nh = drag.origH;
        if (drag.handle.includes('e')) nw = Math.max(minW, drag.origW + dx);
        if (drag.handle.includes('s')) nh = Math.max(minH, drag.origH + dy);
        if (drag.handle.includes('w')) {
          const clampedDx = Math.min(dx, drag.origW - minW);
          nx = drag.origX + clampedDx;
          nw = drag.origW - clampedDx;
        }
        if (drag.handle.includes('n')) {
          const clampedDy = Math.min(dy, drag.origH - minH);
          ny = drag.origY + clampedDy;
          nh = drag.origH - clampedDy;
        }
        syncClient.patchObject(drag.objectId, {
          x: Math.round(nx),
          y: Math.round(ny),
          w: Math.round(nw),
          h: Math.round(nh),
        });
      }
      syncClient.stopUndoCapture();
      return;
    }

    if (drag.type === 'create') {
      syncClient?.stopUndoCapture();
      onToolChange('select');
      if (drag.objectType === 'text' || drag.objectType === 'sticky') {
        const created = spatialRef.current.byId.get(drag.createdId);
        if (created) startTextEditing(created);
      }
      return;
    }

    if (drag.type === 'connector' && syncClient && canEdit) {
      const { fromId, x1, y1, x2, y2, hoverTargetId } = drag.draft;
      if (Math.hypot(x2 - x1, y2 - y1) > 12 || (fromId && hoverTargetId)) {
        const created = syncClient.createObject({
          type: 'connector',
          x: Math.round(x1),
          y: Math.round(y1),
          w: Math.round(Math.abs(x2 - x1)),
          h: Math.round(Math.abs(y2 - y1)),
          endX: Math.round(x2),
          endY: Math.round(y2),
          fromId,
          toId: hoverTargetId,
          text: '',
        });
        syncClient.stopUndoCapture();
        if (created) onSelectionChange([created.id]);
      }
      onToolChange('select');
      scheduleRender();
      return;
    }

    if (drag.type === 'marquee') {
      if (Math.hypot(drag.currWorldX - drag.startWorldX, drag.currWorldY - drag.startWorldY) > 4) {
        const hits = spatialRef.current.queryMarquee({
          minX: drag.startWorldX,
          minY: drag.startWorldY,
          maxX: drag.currWorldX,
          maxY: drag.currWorldY,
        });
        onSelectionChange(hits);
      }
      scheduleRender();
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canEdit) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const world = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, cameraRef.current);
    const hit = spatialRef.current.hitTestPoint(world.x, world.y, cameraRef.current.zoom);
    if (hit) {
      onSelectionChange([hit.id]);
      startTextEditing(hit);
    }
  };

  // Compute screen-space overlay geometry for inline text editor
  const editingObj = editingId ? spatialRef.current.byId.get(editingId) ?? null : null;
  let editorStyle: React.CSSProperties | null = null;
  if (editingObj) {
    const cam = cameraRef.current;
    if (editingObj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(editingObj, spatialRef.current.byId);
      const mid = worldToScreen((x1 + x2) / 2, (y1 + y2) / 2, cam);
      editorStyle = {
        left: mid.x - 90,
        top: mid.y - 18,
        width: 180,
        height: 36,
        fontSize: Math.max(12, (editingObj.fontSize ?? 13) * cam.zoom),
      };
    } else if (editingObj.type === 'frame') {
      const pos = worldToScreen(editingObj.x, editingObj.y - 30, cam);
      editorStyle = {
        left: pos.x,
        top: pos.y,
        width: Math.max(160, Math.min(320, editingObj.w * cam.zoom)),
        height: 30,
        fontSize: 13,
      };
    } else {
      const pos = worldToScreen(editingObj.x, editingObj.y, cam);
      editorStyle = {
        left: pos.x,
        top: pos.y,
        width: Math.max(80, editingObj.w * cam.zoom),
        height: Math.max(40, editingObj.h * cam.zoom),
        fontSize: Math.max(11, (editingObj.fontSize ?? 16) * cam.zoom),
      };
    }
  }

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        data-testid="mirro-canvas"
        style={{ cursor: cursorStyle, touchAction: 'none' }}
        className="block h-full w-full"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => syncClient?.setCursor(null)}
        onDoubleClick={handleDoubleClick}
      />

      {editingObj && editorStyle && (
        <textarea
          ref={textareaRef}
          data-testid="inline-text-editor"
          value={editingText}
          onChange={(e) => {
            setEditingText(e.target.value);
            syncClient?.patchObject(editingObj.id, { text: e.target.value });
          }}
          onBlur={commitTextEditing}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter')) {
              e.preventDefault();
              commitTextEditing();
            }
          }}
          style={editorStyle}
          className="absolute z-30 resize-none rounded-lg border-2 border-indigo-500 bg-white/95 p-2 font-medium text-slate-900 shadow-lg outline-none"
          placeholder={editingObj.type === 'frame' ? 'Frame title...' : 'Type here...'}
        />
      )}
    </div>
  );
});
