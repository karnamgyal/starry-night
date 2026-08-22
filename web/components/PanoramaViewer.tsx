"use client";

// Stand on the street and look up. Drag to turn, scroll to zoom, and flip
// between the sky that is there tonight and the one a shielded retrofit gives
// back -- same corner, same instant, same catalogue, one number different.
//
// The panorama is equirectangular, so it maps onto a sphere with no correction:
// longitude is azimuth, latitude is altitude, both linear. The camera sits at
// the centre and the sphere is turned inside out, which is the whole trick
// behind every Street View style viewer.
//
// IMPORTANT: the image is NOT a full sphere. It covers `vFovDeg` of altitude
// (about 110 degrees, from a little below the horizon up to the zenith),
// because only the sky is worth paying Street View requests for. So the
// geometry is a partial sphere spanning exactly that band -- stretching a
// 110-degree image over a 180-degree sphere would squash the sky and put every
// star at the wrong altitude.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as THREE from "three";
import { BOX_STROKE_SHIELDED, BOX_STROKE_UNSHIELDED } from "@/lib/constants";

export interface PanoramaBand {
  centerAltDeg: number;
  vFovDeg: number;
  leftAzimuthDeg: number;
}

/** Detector output over the day pano (pipeline/detect_pano.py): boxes in
 *  equirect pixels of a w x h image. */
export interface PanoFixtures {
  w: number;
  h: number;
  boxes: Array<{ xyxy: [number, number, number, number]; label: string; confidence: number }>;
}

interface PanoramaViewerProps {
  nowUrl: string;
  restoredUrl: string;
  band: PanoramaBand;
  nowStars: number;
  restoredStars: number;
  label: string;
  attribution?: string;
  fixtures?: PanoFixtures | null;
  onClose: () => void;
}

const DEG = Math.PI / 180;
const MIN_FOV = 30;
const MAX_FOV = 95;
// Fixture highlights sit just inside the pano sphere (radius 500).
const MARKER_RADIUS = 480;
const MARKER_CANVAS_PX = 256;
const MARKER_BORDER_PX = 10;

/** Direction of an equirect texel, matching SphereGeometry's parametrisation
 *  after the `scale(-1, 1, 1)` inside-out flip. */
function texelDirection(uFrac: number, thetaStart: number, thetaLength: number,
                        vFrac: number): THREE.Vector3 {
  const phi = uFrac * Math.PI * 2;
  const theta = thetaStart + vFrac * thetaLength;
  return new THREE.Vector3(
    Math.cos(phi) * Math.sin(theta),
    Math.cos(theta),
    Math.sin(phi) * Math.sin(theta),
  );
}

function markerTexture(color: string, text: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = MARKER_CANVAS_PX;
  const ctx = canvas.getContext("2d")!;
  ctx.strokeStyle = color;
  ctx.lineWidth = MARKER_BORDER_PX;
  ctx.strokeRect(MARKER_BORDER_PX / 2, MARKER_BORDER_PX / 2,
    MARKER_CANVAS_PX - MARKER_BORDER_PX, MARKER_CANVAS_PX - MARKER_BORDER_PX);
  ctx.fillStyle = color;
  ctx.font = "28px sans-serif";
  ctx.fillText(text, MARKER_BORDER_PX, MARKER_CANVAS_PX - MARKER_BORDER_PX - 6);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export default function PanoramaViewer({
  nowUrl,
  restoredUrl,
  band,
  nowStars,
  restoredStars,
  label,
  attribution,
  fixtures,
  onClose,
}: PanoramaViewerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const materialRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const texturesRef = useRef<Record<string, THREE.Texture>>({});
  const sceneRef = useRef<THREE.Scene | null>(null);
  const markerGroupRef = useRef<THREE.Group | null>(null);
  const [fixed, setFixed] = useState(true);
  const [ready, setReady] = useState(false);
  const [showFixtures, setShowFixtures] = useState(true);

  // Escape closes, which is what anyone expects from something full-screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    sceneRef.current = scene;
    const camera = new THREE.PerspectiveCamera(
      75, mount.clientWidth / mount.clientHeight, 0.1, 1000);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      // Keeps the frame readable after compositing, so the browser can capture
      // or save the view. Cheap here: the scene is one textured sphere.
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    mount.appendChild(renderer.domElement);

    // Polar angle runs from the zenith downward, so the band's top edge is the
    // start and its full extent is the length.
    const topAlt = band.centerAltDeg + band.vFovDeg / 2;
    const thetaStart = (90 - topAlt) * DEG;
    const thetaLength = band.vFovDeg * DEG;

    const geometry = new THREE.SphereGeometry(
      500, 96, 64, 0, Math.PI * 2, thetaStart, thetaLength);
    // Viewed from the inside, so flip the sphere rather than the texture --
    // flipping the texture would mirror the sky, which looks fine and is wrong.
    //
    // This single flip is the whole trick, and it must NOT be combined with
    // `side: BackSide`: negating x already reverses the winding, so asking for
    // back faces as well cancels it and every triangle is culled from inside --
    // a perfectly black screen with no error anywhere.
    geometry.scale(-1, 1, 1);

    const material = new THREE.MeshBasicMaterial({ toneMapped: false });
    materialRef.current = material;
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    const loader = new THREE.TextureLoader();
    let loaded = 0;
    for (const [key, url] of [["now", nowUrl], ["restored", restoredUrl]] as const) {
      loader.load(url, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        texturesRef.current[key] = tex;
        loaded += 1;
        if (loaded === 2) setReady(true);
        // Show whichever arrives if nothing is displayed yet.
        if (!material.map) {
          material.map = tex;
          material.needsUpdate = true;
        }
      });
    }

    // Look at the horizon to start, facing north.
    let yaw = 0;
    let pitch = 12 * DEG;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      renderer.domElement.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      // Scale by field of view so dragging feels the same when zoomed in.
      const k = (camera.fov / 75) * 0.0025;
      yaw -= (e.clientX - lastX) * k;
      pitch += (e.clientY - lastY) * k;
      const limit = (band.vFovDeg / 2 - 5) * DEG;
      pitch = Math.max(-limit, Math.min(limit, pitch));
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onUp = (e: PointerEvent) => {
      dragging = false;
      renderer.domElement.releasePointerCapture(e.pointerId);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      camera.fov = Math.max(MIN_FOV, Math.min(MAX_FOV, camera.fov + e.deltaY * 0.05));
      camera.updateProjectionMatrix();
    };

    const el = renderer.domElement;
    el.style.touchAction = "none";
    el.style.cursor = "grab";
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });

    const onResize = () => {
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("resize", onResize);

    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const target = new THREE.Vector3(
        Math.sin(yaw) * Math.cos(pitch),
        Math.sin(pitch),
        -Math.cos(yaw) * Math.cos(pitch),
      );
      camera.lookAt(target);
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("wheel", onWheel);
      for (const tex of Object.values(texturesRef.current)) tex.dispose();
      texturesRef.current = {};
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      if (el.parentNode === mount) mount.removeChild(el);
    };
  }, [nowUrl, restoredUrl, band]);

  // Fixture highlights: each detector box becomes a border plane on the pano
  // sphere, placed with the same parametrisation the sphere geometry uses so
  // the box lands exactly on the pixels it was detected in.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (markerGroupRef.current) {
      scene.remove(markerGroupRef.current);
      markerGroupRef.current.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.MeshBasicMaterial).map?.dispose();
          (o.material as THREE.MeshBasicMaterial).dispose();
        }
      });
      markerGroupRef.current = null;
    }
    if (!fixtures || fixtures.boxes.length === 0) return;

    const topAlt = band.centerAltDeg + band.vFovDeg / 2;
    const thetaStart = (90 - topAlt) * DEG;
    const thetaLength = band.vFovDeg * DEG;
    const group = new THREE.Group();
    for (const box of fixtures.boxes) {
      const [x1, y1, x2, y2] = box.xyxy;
      const u = (x1 + x2) / 2 / fixtures.w;
      const v = (y1 + y2) / 2 / fixtures.h;
      const dir = texelDirection(u, thetaStart, thetaLength, v);
      const theta = thetaStart + v * thetaLength;
      // Angular box extents -> physical size at the marker radius.
      const wM = MARKER_RADIUS * ((x2 - x1) / fixtures.w) * Math.PI * 2 * Math.sin(theta);
      const hM = MARKER_RADIUS * ((y2 - y1) / fixtures.h) * thetaLength;
      const color = box.label === "unshielded" ? BOX_STROKE_UNSHIELDED : BOX_STROKE_SHIELDED;
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(wM * 1.4, hM * 1.2),
        new THREE.MeshBasicMaterial({
          map: markerTexture(color, `${box.label} ${(box.confidence * 100).toFixed(0)}%`),
          transparent: true,
          depthTest: false,
          toneMapped: false,
        }),
      );
      mesh.position.copy(dir.multiplyScalar(MARKER_RADIUS));
      mesh.lookAt(0, 0, 0);
      group.add(mesh);
    }
    group.visible = showFixtures;
    markerGroupRef.current = group;
    scene.add(group);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuild on data only
  }, [fixtures, band]);

  useEffect(() => {
    if (markerGroupRef.current) markerGroupRef.current.visible = showFixtures;
  }, [showFixtures]);

  // The toggle. Swapping one texture is the entire difference between the two
  // skies, which is exactly the point being made.
  useEffect(() => {
    const material = materialRef.current;
    const tex = texturesRef.current[fixed ? "restored" : "now"];
    if (!material || !tex) return;
    material.map = tex;
    material.needsUpdate = true;
  }, [fixed, ready]);

  // Rendered into <body>. The panel that hosts this component slides in with a
  // CSS transform, and a transformed ancestor becomes the containing block for
  // `position: fixed` -- without the portal the "full screen" viewer is trapped
  // inside the 420 px panel.
  return createPortal(
    <div className="fixed inset-0 z-50 bg-black">
      <div ref={mountRef} className="h-full w-full" />

      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start
                      justify-between gap-4 p-5">
        <div className="pointer-events-auto">
          <h2 className="text-lg text-white drop-shadow">{label}</h2>
          <p className="num text-xs text-white/70 drop-shadow">
            {fixed
              ? `${restoredStars} stars visible with shielded lighting`
              : `${nowStars} stars visible tonight`}
          </p>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="pointer-events-auto rounded-lg bg-black/50 px-3 py-1.5 text-sm
                     text-white/90 backdrop-blur hover:bg-black/70"
        >
          ✕
        </button>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col
                      items-center gap-3 p-6">
        <div className="pointer-events-auto flex overflow-hidden rounded-full
                        bg-black/60 p-1 backdrop-blur">
          <button
            onClick={() => setFixed(false)}
            className={`px-5 py-2 text-sm rounded-full transition-colors ${
              !fixed ? "bg-white text-black" : "text-white/80 hover:text-white"
            }`}
          >
            Right now
          </button>
          <button
            onClick={() => setFixed(true)}
            className={`px-5 py-2 text-sm rounded-full transition-colors ${
              fixed ? "bg-white text-black" : "text-white/80 hover:text-white"
            }`}
          >
            If the lights were fixed
          </button>
        </div>
        {fixtures && fixtures.boxes.length > 0 && (
          <button
            onClick={() => setShowFixtures((v) => !v)}
            className={`pointer-events-auto rounded-full px-4 py-1.5 text-xs backdrop-blur
                        transition-colors ${
              showFixtures ? "bg-white/90 text-black" : "bg-black/60 text-white/80 hover:text-white"
            }`}
          >
            {fixtures.boxes.length} fixtures detected ·{" "}
            {fixtures.boxes.filter((b) => b.label === "unshielded").length} unshielded
            {showFixtures ? " · hide" : " · show"}
          </button>
        )}
        <p className="text-[10px] text-white/50">
          Drag to look around · scroll to zoom · same camera, same moment, real star
          positions{attribution ? ` · imagery ${attribution}` : ""}
        </p>
      </div>

      {!ready && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <p className="text-sm text-white/70">Loading the sky…</p>
        </div>
      )}
    </div>,
    document.body,
  );
}
