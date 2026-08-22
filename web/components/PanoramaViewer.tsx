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

export interface PanoramaBand {
  centerAltDeg: number;
  vFovDeg: number;
  leftAzimuthDeg: number;
}

interface PanoramaViewerProps {
  nowUrl: string;
  restoredUrl: string;
  band: PanoramaBand;
  nowStars: number;
  restoredStars: number;
  label: string;
  attribution?: string;
  onClose: () => void;
}

const DEG = Math.PI / 180;
const MIN_FOV = 35;
const MAX_FOV = 85;

export default function PanoramaViewer({
  nowUrl,
  restoredUrl,
  band,
  nowStars,
  restoredStars,
  label,
  attribution,
  onClose,
}: PanoramaViewerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const materialRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const texturesRef = useRef<Record<string, THREE.Texture>>({});
  const [fixed, setFixed] = useState(true);
  const [ready, setReady] = useState(false);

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
    const camera = new THREE.PerspectiveCamera(
      65, mount.clientWidth / mount.clientHeight, 0.1, 1000);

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

    const RADIUS = 500;
    const geometry = new THREE.SphereGeometry(
      RADIUS, 96, 64, 0, Math.PI * 2, thetaStart, thetaLength);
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

    // Fill the open bottom of the sphere band so looking down never reveals a
    // black void. The disc sits exactly at the band's lower edge (altitude =
    // centerAltDeg - vFovDeg/2) and is sized to the ring's radius at that theta.
    const bottomTheta = thetaStart + thetaLength;
    const floorY = RADIUS * Math.cos(bottomTheta);
    const floorR = RADIUS * Math.sin(bottomTheta);
    const floorGeo = new THREE.CircleGeometry(floorR + 2, 64);
    const floorMat = new THREE.MeshBasicMaterial({ color: 0x080808 });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;   // lay flat in xz-plane, normal = +y
    floorMesh.position.y = floorY;
    scene.add(floorMesh);

    const loader = new THREE.TextureLoader();
    let loaded = 0;
    for (const [key, url] of [["now", nowUrl], ["restored", restoredUrl]] as const) {
      loader.load(url, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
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

    // Look slightly upward to start (toward horizon + sky), facing north.
    let yaw = 0;
    let pitch = 20 * DEG;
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
      // Clamp pitch: allow looking up to near-zenith, but only ~30° below
      // horizontal so the floor disc (not a black void) is what you see.
      pitch = Math.max(-30 * DEG, Math.min((band.vFovDeg / 2 - 5) * DEG, pitch));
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
      floorGeo.dispose();
      floorMat.dispose();
      renderer.dispose();
      if (el.parentNode === mount) mount.removeChild(el);
    };
  }, [nowUrl, restoredUrl, band]);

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
