"use client";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { COLORS } from "@/lib/constants";
import type { MapLayer } from "@/components/WorldMap";

interface LayerToggleProps {
  layer: MapLayer;
  onLayerChange: (layer: MapLayer) => void;
  showCells: boolean;
  onShowCellsChange: (show: boolean) => void;
  threeD: boolean;
  onThreeDChange: (on: boolean) => void;
}

export default function LayerToggle({
  layer,
  onLayerChange,
  showCells,
  onShowCellsChange,
  threeD,
  onThreeDChange,
}: LayerToggleProps) {
  return (
    <div className="space-y-2">
      <Tabs value={layer} onValueChange={(v) => onLayerChange(v as MapLayer)}>
        <TabsList className="w-full">
          <TabsTrigger value="vnl" className="flex-1" disabled={!showCells}>
            VNL
          </TabsTrigger>
          <TabsTrigger value="growth" className="flex-1" disabled={!showCells}>
            Growth
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <button
        type="button"
        onClick={() => onShowCellsChange(!showCells)}
        aria-pressed={showCells}
        aria-label={showCells ? "Hide colored grid" : "Show colored grid"}
        className="flex w-full items-center justify-between rounded-lg border-2 px-3 py-2.5 text-sm font-medium transition-colors"
        style={{
          borderColor: showCells ? COLORS.accent : "var(--border)",
          color: showCells ? COLORS.accent : "var(--muted-foreground)",
        }}
      >
        <span>Colored grid</span>
        <span
          className="num rounded px-2 py-0.5 text-xs"
          style={{
            background: showCells ? COLORS.accent : "transparent",
            color: showCells ? "#fff" : "inherit",
            border: showCells ? "none" : "1px solid var(--border)",
          }}
        >
          {showCells ? "On" : "Off"}
        </span>
      </button>

      {/* Lite fallback: 3D buildings + lamp models can stutter on weaker
          machines (e.g. while screen-recording); everything else still works. */}
      <button
        type="button"
        onClick={() => onThreeDChange(!threeD)}
        aria-pressed={threeD}
        className="num flex w-full items-center justify-between rounded-lg border-2 px-3 py-2 text-xs font-medium tracking-wide transition-colors"
        style={{
          borderColor: threeD ? COLORS.accent : "var(--border)",
          color: threeD ? COLORS.accent : "var(--muted-foreground)",
        }}
      >
        <span>3D EFFECTS</span>
        <span
          className="rounded px-2 py-0.5 text-[10px]"
          style={{
            background: threeD ? COLORS.accent : "transparent",
            color: threeD ? "#fff" : "inherit",
            border: threeD ? "none" : "1px solid var(--border)",
          }}
        >
          {threeD ? "ON" : "OFF"}
        </span>
      </button>
    </div>
  );
}
