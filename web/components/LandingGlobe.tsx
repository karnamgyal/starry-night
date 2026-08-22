"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { NIGHT_TEXTURE_PATH, SPIN_DEG_PER_SEC } from "@/lib/constants";

/** Sphere radius including the atmospheric glow shell. */
const SPHERE_RADIUS = 1.06;

function fitCameraDistance(fovDeg: number, aspect: number): number {
  const vFov = (fovDeg * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const limiting = Math.min(vFov, hFov);
  return SPHERE_RADIUS / Math.sin(limiting / 2);
}

/** Decorative globe for the landing page — spins only, no interaction. */
export default function LandingGlobe() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
    camera.position.set(0, 0, 3.1);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.domElement.className = "h-full w-full";
    host.appendChild(renderer.domElement);

    const globeGroup = new THREE.Group();
    globeGroup.rotation.x = 0.16;
    scene.add(globeGroup);

    const loader = new THREE.TextureLoader();
    loader.load(NIGHT_TEXTURE_PATH, (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy();

      const globe = new THREE.Mesh(
        new THREE.SphereGeometry(1, 72, 72),
        new THREE.MeshBasicMaterial({ map: texture }),
      );
      globeGroup.add(globe);

      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(1.04, 72, 72),
        new THREE.MeshBasicMaterial({
          color: 0x6b9fff,
          transparent: true,
          opacity: 0.12,
        }),
      );
      globeGroup.add(glow);
    });

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      globeGroup.rotation.y += ((SPIN_DEG_PER_SEC * Math.PI) / 180) * dt;
      renderer.render(scene, camera);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w === 0 || h === 0) return;
      const aspect = w / h;
      camera.aspect = aspect;
      camera.position.z = fitCameraDistance(camera.fov, aspect);
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      renderer.dispose();
      host.removeChild(renderer.domElement);
    };
  }, []);

  return (
    <div
      ref={hostRef}
      className="pointer-events-none h-full w-full overflow-visible"
      aria-hidden
    />
  );
}
